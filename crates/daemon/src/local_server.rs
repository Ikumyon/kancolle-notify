use crate::cloud::{cloud_request, join_device, Change, SharedState};
use crate::config::{ensure_asset_dirs, read_config, remove_runtime, save_config, LocalConfig};
use crate::platform::{
    autostart_status, disable_autostart, disable_custom_appid, enable_autostart,
    enable_custom_appid, is_custom_appid_enabled, open_directory, play_sound_only,
    send_notification,
};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use futures_util::stream::Stream;
use reqwest::{Client, Method};
use serde::Deserialize;
use serde_json::Value;
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::{broadcast, watch, Notify};
use tokio::time::{sleep, Duration};

const EMBEDDED_UI_HTML: &str = include_str!("../assets/index.html");

#[derive(Clone)]
pub struct LocalAppState {
    pub config_lock: Arc<tokio::sync::Mutex<()>>,
    pub base_dir: PathBuf,
    pub token: String,
    pub port: u16,
    pub is_temporary: bool,
    pub shared: SharedState,
    pub events_tx: broadcast::Sender<Change>,
    pub reconnect_tx: watch::Sender<u64>,
    pub shutdown_notify: Arc<Notify>,
    pub http_client: Client,
    pub sse_clients: Arc<AtomicUsize>,
}

#[derive(Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

fn verify_local_request(state: &LocalAppState, headers: &HeaderMap, query_token: Option<&str>) -> Result<(), StatusCode> {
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
    let header_token = headers.get("x-local-token").and_then(|v| v.to_str().ok());
    let provided = header_token.or(query_token).unwrap_or("");
    if provided != state.token {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

async fn index_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, q.token.as_deref()) {
        return code.into_response();
    }
    Html(EMBEDDED_UI_HTML).into_response()
}

async fn get_state_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    Json(local_update(&state.shared, None).await).into_response()
}

async fn reload_config_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<String>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    match target.as_str() {
        "config" => {
            let Ok(_guard) = state.config_lock.try_lock() else {
                return config_busy();
            };
            match read_config(&state.base_dir) {
                Ok(cfg) => apply_config(&state, cfg, false).await,
                Err(e) => return config_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
            }
        }
        "appid" => {
            if state.events_tx.send(Change::AppId).is_err() {
                is_custom_appid_enabled();
            }
        }
        "autostart" => {
            let _ = state.events_tx.send(Change::Autostart);
        }
        _ => return StatusCode::NOT_FOUND.into_response(),
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn local_update(shared: &SharedState, change: Option<Change>) -> Value {
    let mut data = serde_json::json!({});
    if matches!(change, None | Some(Change::Autostart)) {
        data["autostart"] = serde_json::json!(autostart_status());
    }
    if matches!(change, None | Some(Change::AppId)) {
        data["customAppid"] = Value::Bool(is_custom_appid_enabled());
    }
    let st = shared.read().await;
    if matches!(change, None | Some(Change::Daemon | Change::Connection)) {
        data["daemon"] = serde_json::json!(&*st);
    }
    if matches!(change, None | Some(Change::Config | Change::Connection)) {
        data["config"] = serde_json::json!(&st.config);
    }
    data
}

async fn sse_events_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, StatusCode> {
    verify_local_request(&state, &headers, q.token.as_deref())?;
    let rx = state.events_tx.subscribe();
    let counter = state.sse_clients.clone();
    counter.fetch_add(1, Ordering::SeqCst);

    let base_dir = state.base_dir.clone();
    let is_temporary = state.is_temporary;

    struct ClientGuard {
        counter: Arc<AtomicUsize>,
        base_dir: PathBuf,
        is_temporary: bool,
    }
    impl Drop for ClientGuard {
        fn drop(&mut self) {
            let prev = self.counter.fetch_sub(1, Ordering::SeqCst);
            if self.is_temporary && prev <= 1 {
                let counter = self.counter.clone();
                let base_dir = self.base_dir.clone();
                tokio::spawn(async move {
                    sleep(Duration::from_secs(3)).await;
                    if counter.load(Ordering::SeqCst) == 0 {
                        remove_runtime(&base_dir);
                        std::process::exit(0);
                    }
                });
            }
        }
    }

    let guard = ClientGuard {
        counter,
        base_dir,
        is_temporary,
    };

    let stream = futures_util::stream::unfold(
        (rx, guard, state.shared, true),
        |(mut rx, guard, shared, initial)| async move {
            let change = if initial { None } else { Some(rx.recv().await.ok()?) };
            let data = local_update(&shared, change).await;
            Some((Ok(Event::default().data(data.to_string())), (rx, guard, shared, false)))
        },
    );

    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalNotifyPatch {
    muted: Option<bool>,
    app_window_mode: Option<bool>,
}

async fn update_config_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Json(patch): Json<LocalNotifyPatch>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let Ok(_guard) = state.config_lock.try_lock() else {
        return config_busy();
    };
    let mut next_cfg = match read_config(&state.base_dir) {
        Ok(cfg) => cfg,
        Err(e) => return config_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let prev = next_cfg.local_notify.clone();
    if let Some(muted) = patch.muted {
        next_cfg.local_notify.muted = muted;
    }
    if let Some(mode) = patch.app_window_mode {
        next_cfg.local_notify.app_window_mode = mode;
    }
    if next_cfg.local_notify != prev {
        if let Err(e) = save_config(&state.base_dir, &next_cfg) {
            return config_error(StatusCode::INTERNAL_SERVER_ERROR, &e);
        }
    }
    apply_config(&state, next_cfg, false).await;
    Json(serde_json::json!({"ok":true})).into_response()
}

async fn proxy_cloud_handler(
    state: LocalAppState,
    headers: HeaderMap,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let cfg = state.shared.read().await.config.clone();
    match cloud_request(&state.http_client, &cfg, method, path, body).await {
        Ok(val) => Json(val).into_response(),
        Err(e) => (StatusCode::BAD_GATEWAY, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
struct TestLocalNotifyRequest {
    kind: Option<String>,
}

#[derive(Deserialize)]
struct OpenDirRequest {
    target: Option<String>,
    dir: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateConnectionRequest {
    server_url: String,
    device_id: Option<String>,
    device_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JoinRequest {
    server_url: String,
    device_name: String,
    code: String,
}

fn local_test_message(kind: &str) -> (&'static str, &'static str) {
    match kind {
        "expedition" => ("[ローカルテスト] 遠征帰投", "テスト通知（遠征）です。"),
        "repair" => ("[ローカルテスト] 入渠完了", "テスト通知（入渠）です。"),
        "build" => ("[ローカルテスト] 建造完了", "テスト通知（建造）です。"),
        "akashi" => ("[ローカルテスト] 泊地修理", "テスト通知（泊地修理）です。"),
        "fatigue" => ("[ローカルテスト] 疲労回復", "テスト通知（疲労回復）です。"),
        "manual" => ("[ローカルテスト] 手動予約", "テスト通知（手動予約）です。"),
        _ => ("[ローカルテスト] 艦これ通知", "ローカル OS 通知と音声のテストです。"),
    }
}

async fn test_local_notify_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    body: Option<Json<TestLocalNotifyRequest>>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let kind = body
        .and_then(|Json(b)| b.kind)
        .unwrap_or_else(|| "default".to_string());
    let kind = kind.trim();
    let kind = if kind.is_empty() { "default" } else { kind };
    if !matches!(
        kind,
        "expedition" | "repair" | "build" | "akashi" | "fatigue" | "manual" | "default"
    ) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "不正な通知種別です" })),
        )
            .into_response();
    }

    let cfg = state.shared.read().await.config.clone();
    let play_sound = !cfg.local_notify.muted;
    let custom_sound = cfg.local_notify.sounds.get(kind).map(|x| x.as_str());
    let custom_icon = cfg.local_notify.icons.get(kind).map(|x| x.as_str());
    let (title, msg_body) = local_test_message(kind);

    match send_notification(
        &state.base_dir,
        kind,
        title,
        msg_body,
        play_sound,
        custom_sound,
        custom_icon,
    ) {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

async fn open_dir_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Json(body): Json<OpenDirRequest>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let target = body.target.or(body.dir).unwrap_or_default();
    let target = target.trim();
    if target != "icons" && target != "sounds" {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "target は icons または sounds を指定してください" })),
        )
            .into_response();
    }

    ensure_asset_dirs(&state.base_dir);
    let dir_path = state.base_dir.join(target);
    match open_directory(&dir_path) {
        Ok(()) => Json(serde_json::json!({
            "ok": true,
            "path": dir_path.to_string_lossy(),
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

fn config_error(status: StatusCode, error: &str) -> axum::response::Response {
    (status, Json(serde_json::json!({ "error": error }))).into_response()
}

fn config_busy() -> axum::response::Response {
    config_error(StatusCode::CONFLICT, "接続設定を更新中です。完了後に操作してください。")
}

async fn join_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Json(body): Json<JoinRequest>,
) -> axum::response::Response {
    if let Err(status) = verify_local_request(&state, &headers, None) {
        return status.into_response();
    }
    let Ok(_guard) = state.config_lock.try_lock() else {
        return config_busy();
    };
    let server_url = body.server_url.trim().trim_end_matches('/');
    if let Err(error) = kancolle_protocol::validate_server_url(server_url) {
        return config_error(StatusCode::BAD_REQUEST, error);
    }
    let name = body.device_name.trim();
    if !(1..=100).contains(&name.encode_utf16().count()) {
        return config_error(StatusCode::BAD_REQUEST, "端末名は1～100文字で入力してください。");
    }
    let code = body.code.trim().to_ascii_uppercase();
    if code.len() != 8 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return config_error(StatusCode::BAD_REQUEST, "招待コードは半角英数字8文字で入力してください。");
    }
    // 既存の設定が読めない場合は、1回限りのコードを消費しない。
    let mut cfg = match read_config(&state.base_dir) {
        Ok(cfg) => cfg,
        Err(e) => return config_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let (id, token) = match join_device(server_url, name, &code).await {
        Ok(device) => device,
        Err(e) => return config_error(StatusCode::BAD_GATEWAY, &e),
    };
    cfg.server_url = server_url.to_owned();
    cfg.device_id = id;
    cfg.device_token = token;
    save_and_reconnect(&state, cfg, true).await
}

async fn update_connection_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
    Json(body): Json<UpdateConnectionRequest>,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let server_url = body.server_url.trim().trim_end_matches('/').to_string();
    let device_token = body.device_token.trim().to_string();
    if let Err(error) = kancolle_protocol::validate_server_url(&server_url) {
        return config_error(StatusCode::BAD_REQUEST, error);
    }
    if let Err(error) = crate::config::validate_device_token(&device_token) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": error })),
        )
            .into_response();
    }

    let Ok(_guard) = state.config_lock.try_lock() else {
        return config_busy();
    };
    let mut cfg = match read_config(&state.base_dir) {
        Ok(cfg) => cfg,
        Err(e) => return config_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let previous = cfg.clone();
    cfg.server_url = server_url;
    if let Some(device_id) = body.device_id {
        cfg.device_id = device_id.trim().to_string();
    }
    cfg.device_token = device_token;
    if cfg == previous {
        apply_config(&state, cfg, true).await;
        return Json(serde_json::json!({"ok":true})).into_response();
    }
    save_and_reconnect(&state, cfg, false).await
}

async fn save_and_reconnect(
    state: &LocalAppState,
    cfg: LocalConfig,
    joined: bool,
) -> axum::response::Response {
    if let Err(e) = save_config(&state.base_dir, &cfg) {
        let message = if joined {
            format!("端末登録は完了しましたが設定を保存できませんでした。招待コードは使用済みです。{e}")
        } else {
            e
        };
        return config_error(StatusCode::INTERNAL_SERVER_ERROR, &message);
    }

    apply_config(state, cfg, true).await;
    Json(serde_json::json!({"ok":true})).into_response()
}

async fn apply_config(state: &LocalAppState, cfg: LocalConfig, retry: bool) {
    let mut st = state.shared.write().await;
    let reconnect = st.config.server_url != cfg.server_url
        || st.config.device_token != cfg.device_token
        || (retry && !st.connected);
    if !reconnect && st.config == cfg {
        return;
    }
    st.config = cfg;
    let change = if reconnect {
        st.connected = false;
        st.last_error = None;
        st.snapshot = None;
        st.ws_parse_error = None;
        state.reconnect_tx.send_modify(|v| *v = v.wrapping_add(1));
        Change::Connection
    } else {
        Change::Config
    };
    let _ = state.events_tx.send(change);
}

async fn stop_daemon_handler(
    State(state): State<LocalAppState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(code) = verify_local_request(&state, &headers, None) {
        return code.into_response();
    }
    let base_dir = state.base_dir.clone();
    let shutdown_notify = state.shutdown_notify.clone();
    tokio::spawn(async move {
        sleep(Duration::from_millis(150)).await;
        remove_runtime(&base_dir);
        shutdown_notify.notify_one();
        sleep(Duration::from_millis(300)).await;
        std::process::exit(0);
    });
    Json(serde_json::json!({ "ok": true })).into_response()
}

pub fn build_router(state: LocalAppState) -> Router {
    Router::new()
        .route("/", get(index_handler))
        .route("/local/v1/state", get(get_state_handler))
        .route("/local/v1/events", get(sse_events_handler))
        .route("/local/v1/config", patch(update_config_handler))
        .route("/local/v1/reload/{target}", post(reload_config_handler))
        .route("/local/v1/config/connection", post(update_connection_handler))
        .route("/local/v1/config/join", post(join_handler))
        .route("/local/v1/notify/test-local", post(test_local_notify_handler))
        .route("/local/v1/open-dir", post(open_dir_handler))
        .route("/local/v1/daemon/stop", post(stop_daemon_handler))
        .route(
            "/local/v1/sound/test/{kind}",
            post(|State(s): State<LocalAppState>, h: HeaderMap, AxumPath(kind): AxumPath<String>| async move {
                if let Err(code) = verify_local_request(&s, &h, None) {
                    return code.into_response();
                }
                let cfg = s.shared.read().await.config.clone();
                let custom = cfg.local_notify.sounds.get(&kind).map(|x| x.as_str());
                match play_sound_only(&s.base_dir, &kind, custom) {
                    Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
                    Err(e) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": e }))).into_response(),
                }
            }),
        )
        .route(
            "/local/v1/os/autostart",
            post(|State(s): State<LocalAppState>, h: HeaderMap, Json(body): Json<Value>| async move {
                if let Err(code) = verify_local_request(&s, &h, None) {
                    return code.into_response();
                }
                let enabled = body["enabled"].as_bool().unwrap_or(false);
                let res = if enabled { enable_autostart() } else { disable_autostart() };
                match res {
                    Ok(()) => {
                        let _ = s.events_tx.send(Change::Autostart);
                        Json(serde_json::json!({"ok":true})).into_response()
                    }
                    Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
                }
            }),
        )
        .route(
            "/local/v1/os/appid",
            post(|State(s): State<LocalAppState>, h: HeaderMap, Json(body): Json<Value>| async move {
                if let Err(code) = verify_local_request(&s, &h, None) {
                    return code.into_response();
                }
                let enabled = body["enabled"].as_bool().unwrap_or(false);
                let res = if enabled { enable_custom_appid(&s.base_dir) } else { disable_custom_appid() };
                match res {
                    Ok(()) => {
                        let _ = s.events_tx.send(Change::AppId);
                        Json(serde_json::json!({"ok":true})).into_response()
                    }
                    Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
                }
            }),
        )
        .route(
            "/local/v1/cloud/settings",
            patch(|State(s): State<LocalAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                proxy_cloud_handler(s, h, Method::PATCH, "/api/v1/settings", Some(b)).await
            }),
        )
        .route(
            "/local/v1/cloud/manual",
            post(|State(s): State<LocalAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                proxy_cloud_handler(s, h, Method::POST, "/api/v1/manual", Some(b)).await
            }),
        )
        .route(
            "/local/v1/cloud/manual/{id}",
            delete(|State(s): State<LocalAppState>, h: HeaderMap, AxumPath(id): AxumPath<String>| async move {
                proxy_cloud_handler(s, h, Method::DELETE, &format!("/api/v1/manual/{id}"), None).await
            }),
        )
        .route(
            "/local/v1/cloud/notify/test",
            post(|State(s): State<LocalAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                proxy_cloud_handler(s, h, Method::POST, "/api/v1/notify/test", Some(b)).await
            }),
        )
        .route(
            "/local/v1/cloud/diagnostics",
            post(|State(s): State<LocalAppState>, h: HeaderMap, Json(b): Json<Value>| async move {
                proxy_cloud_handler(s, h, Method::POST, "/api/v1/diagnostics", Some(b)).await
            }),
        )
        .route(
            "/local/v1/cloud/diagnostics/logs",
            get(|State(s): State<LocalAppState>, h: HeaderMap| async move {
                proxy_cloud_handler(s, h, Method::GET, "/api/v1/diagnostics/logs", None).await
            }),
        )
        .route(
            "/local/v1/cloud/invites",
            post(|State(s): State<LocalAppState>, h: HeaderMap| async move {
                proxy_cloud_handler(s, h, Method::POST, "/api/v1/invites", Some(serde_json::json!({}))).await
            }),
        )
        .route(
            "/local/v1/cloud/devices",
            get(|State(s): State<LocalAppState>, h: HeaderMap| async move {
                proxy_cloud_handler(s, h, Method::GET, "/api/v1/devices", None).await
            }),
        )
        .route(
            "/local/v1/cloud/devices/{id}",
            delete(|State(s): State<LocalAppState>, h: HeaderMap, AxumPath(id): AxumPath<String>| async move {
                proxy_cloud_handler(s, h, Method::DELETE, &format!("/api/v1/devices/{id}"), None).await
            }),
        )
        .with_state(state)
}
