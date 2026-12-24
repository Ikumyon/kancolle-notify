use crate::cloudflare::{
    delete_worker, deploy_worker_bundle, list_accounts, put_worker_secret,
};
use crate::deploy_local::{
    deploy_embedded_local, read_existing_config, write_portable_configs,
};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::stream::{self, Stream};
use kancolle_protocol::{
    negotiate_protocol_version, DeviceJoinRequest, DeviceJoinResponse, HealthResponse,
    CLOUD_HTTP_VERSION, CLOUD_WS_VERSION, PROTOCOL_HEADER,
};
use rand::Rng;
use reqwest::Client;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::time::{sleep, Duration};

const EMBEDDED_SETUP_HTML: &str = include_str!("../assets/index.html");
const EMBEDDED_RELEASE_VERSION: &str = match option_env!("KANCOLLE_RELEASE_VERSION") {
    Some(v) => v,
    None => "dev",
};
const EMBEDDED_SERVER_HASH: &str = match option_env!("KANCOLLE_SERVER_HASH") {
    Some(v) => v,
    None => "dev",
};
const EMBEDDED_SERVER_WORKER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/server-worker.js"));
const EMBEDDED_EXTENSION_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/extension.zip"));
const EMBEDDED_DESKTOP_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/desktop.zip"));

#[derive(Clone)]
pub struct SetupAppState {
    pub token: String,
    pub default_dir: PathBuf,
    pub http_client: Client,
    pub sse_clients: Arc<AtomicUsize>,
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

fn verify_local(
    state: &SetupAppState,
    headers: &HeaderMap,
    q_token: Option<&str>,
) -> Result<(), StatusCode> {
    if let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) {
        if !host.starts_with("127.0.0.1:") && !host.starts_with("localhost:") {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        if !origin.starts_with("http://127.0.0.1:") && !origin.starts_with("http://localhost:") {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    let provided = headers
        .get("x-local-token")
        .and_then(|v| v.to_str().ok())
        .or(q_token)
        .unwrap_or("");
    if provided != state.token {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

fn generate_random_token() -> String {
    let mut rng = rand::rng();
    let bytes: [u8; 24] = rng.random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    format!("{:x}", h.finalize())
}

async fn apply_optional_secrets(
    client: &Client,
    api_token: &str,
    account_id: &str,
    secrets: &Value,
) -> Result<(), String> {
    let mapping = [
        ("discordWebhookUrl", "DISCORD_WEBHOOK_URL"),
        ("telegramBotToken", "TELEGRAM_BOT_TOKEN"),
        ("telegramChatId", "TELEGRAM_CHAT_ID"),
        ("telegramWebhookSecret", "TELEGRAM_WEBHOOK_SECRET"),
    ];
    for (json_key, secret_name) in mapping {
        if let Some(val) = secrets[json_key].as_str() {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                put_worker_secret(client, api_token, account_id, secret_name, trimmed).await?;
            }
        }
    }
    Ok(())
}

async fn fetch_health(client: &Client, server_url: &str) -> Result<HealthResponse, String> {
    kancolle_protocol::validate_server_url(server_url)?;
    let base = server_url.trim_end_matches('/');
    let res = client
        .get(format!("{base}/api/v1/health"))
        .send()
        .await
        .map_err(|e| format!("サーバー接続に失敗しました: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("サーバー応答エラー: HTTP {}", res.status()));
    }
    res.json::<HealthResponse>()
        .await
        .map_err(|e| format!("ヘルス応答の解析に失敗しました: {e}"))
}

fn check_protocol_compat(health: &HealthResponse) -> Result<(), String> {
    if negotiate_protocol_version(&[CLOUD_HTTP_VERSION], &health.protocols.cloud_http).is_none() {
        return Err("cloud_http プロトコル互換性なし（setup と server の更新が必要）".to_string());
    }
    if negotiate_protocol_version(&[CLOUD_WS_VERSION], &health.protocols.cloud_ws).is_none() {
        return Err("cloud_ws プロトコル互換性なし（desktop と server の更新が必要）".to_string());
    }
    Ok(())
}

async fn sse_events_handler(
    State(state): State<SetupAppState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, StatusCode> {
    verify_local(&state, &headers, q.token.as_deref())?;
    let counter = state.sse_clients.clone();
    counter.fetch_add(1, Ordering::SeqCst);

    struct ClientGuard {
        counter: Arc<AtomicUsize>,
    }
    impl Drop for ClientGuard {
        fn drop(&mut self) {
            let prev = self.counter.fetch_sub(1, Ordering::SeqCst);
            if prev <= 1 {
                let counter = self.counter.clone();
                tokio::spawn(async move {
                    sleep(Duration::from_secs(3)).await;
                    if counter.load(Ordering::SeqCst) == 0 {
                        std::process::exit(0);
                    }
                });
            }
        }
    }

    let guard = ClientGuard { counter };
    let stream = stream::unfold(guard, |guard| async move {
        sleep(Duration::from_secs(30)).await;
        Some((Ok(Event::default().data("ping")), guard))
    });

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

pub fn build_setup_router(state: SetupAppState) -> Router {
    Router::new()
        .route(
            "/",
            get(|State(s): State<SetupAppState>, h: HeaderMap, Query(q): Query<TokenQuery>| async move {
                if let Err(code) = verify_local(&s, &h, q.token.as_deref()) {
                    return code.into_response();
                }
                Html(EMBEDDED_SETUP_HTML).into_response()
            }),
        )
        .route("/setup/v1/events", get(sse_events_handler))
        .route(
            "/setup/v1/local-status",
            get(|State(s): State<SetupAppState>, h: HeaderMap| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let existing_server_url = read_existing_config(&s.default_dir)
                    .map(|c| c.server_url)
                    .unwrap_or_default();
                let has_embedded = !EMBEDDED_SERVER_WORKER.is_empty()
                    && !EMBEDDED_EXTENSION_ZIP.is_empty()
                    && !EMBEDDED_DESKTOP_ZIP.is_empty();
                Json(serde_json::json!({
                    "defaultDir": s.default_dir.to_string_lossy(),
                    "releaseVersion": EMBEDDED_RELEASE_VERSION,
                    "serverHash": EMBEDDED_SERVER_HASH,
                    "hasEmbeddedBundle": has_embedded,
                    "existingServerUrl": existing_server_url,
                }))
                .into_response()
            }),
        )
        .route(
            "/setup/v1/server-check",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let server_url = b["serverUrl"].as_str().unwrap_or("").trim();
                if server_url.is_empty() {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "serverUrl を入力してください" })),
                    )
                        .into_response();
                }
                match fetch_health(&s.http_client, server_url).await {
                    Ok(health) => {
                        let compat = check_protocol_compat(&health);
                        let needs_update = health.server_hash != EMBEDDED_SERVER_HASH;
                        Json(serde_json::json!({
                            "reachable": true,
                            "serverVersion": health.server_version,
                            "serverHash": health.server_hash,
                            "needsServerUpdate": needs_update,
                            "protocolCompatible": compat.is_ok(),
                            "protocolError": compat.err(),
                        }))
                        .into_response()
                    }
                    Err(e) => Json(serde_json::json!({
                        "reachable": false,
                        "error": e,
                    }))
                    .into_response(),
                }
            }),
        )
        .route(
            "/setup/v1/cloudflare/accounts",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let token = b["apiToken"].as_str().unwrap_or("");
                match list_accounts(&s.http_client, token).await {
                    Ok(accounts) => Json(serde_json::json!({ "accounts": accounts })).into_response(),
                    Err(e) => (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response(),
                }
            }),
        )
        .route(
            "/setup/v1/mode/new",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                if EMBEDDED_SERVER_WORKER.is_empty() {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": "このセットアップバイナリには server-worker.js が内蔵されていません" })),
                    )
                        .into_response();
                }
                let api_token = b["apiToken"].as_str().unwrap_or("");
                let account_id = b["accountId"].as_str().unwrap_or("");
                let target_dir = PathBuf::from(
                    b["targetDir"]
                        .as_str()
                        .unwrap_or(&s.default_dir.to_string_lossy()),
                );
                let preset = b["preset"].as_str().unwrap_or("both");

                let server_url = match deploy_worker_bundle(
                    &s.http_client,
                    api_token,
                    account_id,
                    EMBEDDED_SERVER_WORKER.to_vec(),
                )
                .await
                {
                    Ok(u) => u,
                    Err(e) => {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({ "error": e })),
                        )
                            .into_response();
                    }
                };

                let device_token = generate_random_token();
                let token_hash = sha256_hex(&device_token);
                if let Err(e) = put_worker_secret(
                    &s.http_client,
                    api_token,
                    account_id,
                    "BOOTSTRAP_TOKEN_HASH",
                    &token_hash,
                )
                .await
                {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                if let Err(e) =
                    apply_optional_secrets(&s.http_client, api_token, account_id, &b["secrets"]).await
                {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                let with_ext = preset == "both" || preset == "play_only";
                let with_desktop = preset == "both" || preset == "notify_only";
                if let Err(e) = deploy_embedded_local(
                    &target_dir,
                    with_ext,
                    with_desktop,
                    EMBEDDED_EXTENSION_ZIP,
                    EMBEDDED_DESKTOP_ZIP,
                ) {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                if let Err(e) = write_portable_configs(
                    &target_dir,
                    &server_url,
                    "owner-bootstrap",
                    &device_token,
                    with_ext,
                ) {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                Json(serde_json::json!({
                    "ok": true,
                    "serverUrl": server_url,
                    "deviceToken": device_token,
                    "targetDir": target_dir.to_string_lossy(),
                }))
                .into_response()
            }),
        )
        .route(
            "/setup/v1/mode/deploy",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let target_dir = PathBuf::from(
                    b["targetDir"]
                        .as_str()
                        .unwrap_or(&s.default_dir.to_string_lossy()),
                );
                let preset = b["preset"].as_str().unwrap_or("both");
                let update_server = b["updateServer"].as_bool().unwrap_or(false);

                if update_server {
                    if EMBEDDED_SERVER_WORKER.is_empty() {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(serde_json::json!({ "error": "server-worker.js が内蔵されていません" })),
                        )
                            .into_response();
                    }
                    let api_token = b["apiToken"].as_str().unwrap_or("");
                    let account_id = b["accountId"].as_str().unwrap_or("");
                    if let Err(e) = deploy_worker_bundle(
                        &s.http_client,
                        api_token,
                        account_id,
                        EMBEDDED_SERVER_WORKER.to_vec(),
                    )
                    .await
                    {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({ "error": e })),
                        )
                            .into_response();
                    }
                    if let Err(e) =
                        apply_optional_secrets(&s.http_client, api_token, account_id, &b["secrets"])
                            .await
                    {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({ "error": e })),
                        )
                            .into_response();
                    }
                }

                let with_ext = preset == "both" || preset == "play_only";
                let with_desktop = preset == "both" || preset == "notify_only";
                if let Err(e) = deploy_embedded_local(
                    &target_dir,
                    with_ext,
                    with_desktop,
                    EMBEDDED_EXTENSION_ZIP,
                    EMBEDDED_DESKTOP_ZIP,
                ) {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                Json(serde_json::json!({
                    "ok": true,
                    "targetDir": target_dir.to_string_lossy(),
                    "serverUpdated": update_server,
                }))
                .into_response()
            }),
        )
        .route(
            "/setup/v1/mode/join",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let server_url = b["serverUrl"].as_str().unwrap_or("").trim_end_matches('/');
                let code = b["inviteCode"].as_str().unwrap_or("");
                let device_name = b["deviceName"].as_str().unwrap_or("PC");
                let request = match DeviceJoinRequest::new(code, device_name) {
                    Ok(request) => request,
                    Err(error) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({ "error": error })),
                        )
                            .into_response();
                    }
                };
                let target_dir = PathBuf::from(
                    b["targetDir"]
                        .as_str()
                        .unwrap_or(&s.default_dir.to_string_lossy()),
                );
                let preset = b["preset"].as_str().unwrap_or("both");

                let health = match fetch_health(&s.http_client, server_url).await {
                    Ok(h) => h,
                    Err(e) => {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({ "error": e })),
                        )
                            .into_response();
                    }
                };
                if let Err(e) = check_protocol_compat(&health) {
                    return (
                        StatusCode::CONFLICT,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                let join_res = s
                    .http_client
                    .post(format!("{server_url}/api/v1/devices/join"))
                    .header(PROTOCOL_HEADER, CLOUD_HTTP_VERSION.to_string())
                    .json(&request)
                    .send()
                    .await;
                let Ok(res) = join_res else {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": "サーバー接続に失敗しました" })),
                    )
                        .into_response();
                };
                if !res.status().is_success() {
                    return (
                        StatusCode::CONFLICT,
                        Json(serde_json::json!({ "error": "招待コードが無効です" })),
                    )
                        .into_response();
                };
                let Ok(DeviceJoinResponse { device_id, device_token }) =
                    res.json::<DeviceJoinResponse>().await
                else {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": "端末登録の応答が不正です。招待コードは使用済みの可能性があります。" })),
                    )
                        .into_response();
                };

                let with_ext = preset == "both" || preset == "play_only";
                let with_desktop = preset == "both" || preset == "notify_only";
                if let Err(e) = deploy_embedded_local(
                    &target_dir,
                    with_ext,
                    with_desktop,
                    EMBEDDED_EXTENSION_ZIP,
                    EMBEDDED_DESKTOP_ZIP,
                ) {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                if let Err(e) = write_portable_configs(
                    &target_dir,
                    server_url,
                    &device_id,
                    &device_token,
                    with_ext,
                ) {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response();
                }

                Json(serde_json::json!({
                    "ok": true,
                    "serverUrl": server_url,
                    "deviceId": device_id,
                    "deviceToken": device_token,
                }))
                .into_response()
            }),
        )
        .route(
            "/setup/v1/test-connection",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let server_url = b["serverUrl"].as_str().unwrap_or("").trim_end_matches('/');
                if let Err(error) = kancolle_protocol::validate_server_url(server_url) {
                    return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": error }))).into_response();
                }
                let device_token = b["deviceToken"].as_str().unwrap_or("");
                let res = s
                    .http_client
                    .get(format!("{server_url}/api/v1/auth"))
                    .header("Authorization", format!("Bearer {device_token}"))
                    .header(PROTOCOL_HEADER, CLOUD_HTTP_VERSION.to_string())
                    .send()
                    .await;
                match res {
                    Ok(r) if r.status().is_success() => {
                        Json(serde_json::json!({ "ok": true })).into_response()
                    }
                    Ok(r) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": format!("接続テスト失敗: HTTP {}", r.status()) })),
                    )
                        .into_response(),
                    Err(e) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": format!("接続テスト失敗: {e}") })),
                    )
                        .into_response(),
                }
            }),
        )
        .route(
            "/setup/v1/test-notify",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let server_url = b["serverUrl"].as_str().unwrap_or("").trim_end_matches('/');
                if let Err(error) = kancolle_protocol::validate_server_url(server_url) {
                    return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": error }))).into_response();
                }
                let device_token = b["deviceToken"].as_str().unwrap_or("");
                let provider = b["provider"].as_str().unwrap_or("all");
                let res = s
                    .http_client
                    .post(format!("{server_url}/api/v1/notify/test"))
                    .header("Authorization", format!("Bearer {device_token}"))
                    .header(PROTOCOL_HEADER, CLOUD_HTTP_VERSION.to_string())
                    .json(&serde_json::json!({ "provider": provider }))
                    .send()
                    .await;
                match res {
                    Ok(r) if r.status().is_success() => {
                        let body = r.json::<Value>().await.unwrap_or(Value::Null);
                        Json(body).into_response()
                    }
                    Ok(r) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": format!("通知テスト失敗: HTTP {}", r.status()) })),
                    )
                        .into_response(),
                    Err(e) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": format!("通知テスト失敗: {e}") })),
                    )
                        .into_response(),
                }
            }),
        )
        .route(
            "/setup/v1/mode/delete-cloud",
            post(|State(s): State<SetupAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                let api_token = b["apiToken"].as_str().unwrap_or("");
                let account_id = b["accountId"].as_str().unwrap_or("");
                match delete_worker(&s.http_client, api_token, account_id).await {
                    Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
                    Err(e) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({ "error": e })),
                    )
                        .into_response(),
                }
            }),
        )
        .route(
            "/setup/v1/shutdown",
            post(|State(s): State<SetupAppState>, h: HeaderMap| async move {
                if let Err(code) = verify_local(&s, &h, None) {
                    return code.into_response();
                }
                tokio::spawn(async {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    std::process::exit(0);
                });
                Json(serde_json::json!({ "ok": true })).into_response()
            }),
        )
        .with_state(state)
}
