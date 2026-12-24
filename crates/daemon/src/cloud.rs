use crate::config::{validate_device_token, LocalConfig};
use crate::platform::send_notification;
use futures_util::{SinkExt, StreamExt};
use kancolle_protocol::{
    DaemonWsMessage, ServerWsMessage, Snapshot, CLOUD_HTTP_VERSION, CLOUD_WS_VERSION, PROTOCOL_HEADER,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{broadcast, watch, RwLock};
use tokio::time::{sleep, Duration};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

const AUTH_ERROR: &str = "クラウド認証に失敗しました。「接続設定」でサーバー URL と認証トークンを確認し、「保存して再接続」を押してください。";

#[derive(Clone, Copy)]
pub enum Change {
    Daemon,
    Config,
    Connection,
    Autostart,
    AppId,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSharedState {
    #[serde(skip)]
    pub config: LocalConfig,
    pub connected: bool,
    pub mode: String,
    pub pid: u32,
    pub last_error: Option<String>,
    pub snapshot: Option<Snapshot>,
    pub ws_parse_error: Option<WsParseError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WsParseError {
    count: u64,
    occurred_at: u64,
    reason: String,
}

// 受信本文や serde のエラー原文には通知内容などが含まれ得る。
fn parse_failure(text: &str, error: &serde_json::Error) -> String {
    #[derive(Deserialize)]
    struct Header<'a> {
        #[serde(rename = "type")]
        kind: &'a str,
    }
    match error.classify() {
        serde_json::error::Category::Data => {
            let kind = match serde_json::from_str::<Header>(text).map(|h| h.kind) {
                Ok("snapshot") => "全体データ",
                Ok("timers_updated") => "タイマー更新",
                Ok("settings_updated") => "設定更新",
                Ok("diagnostics_updated") => "診断状態の更新",
                Ok("notification") => "通知",
                Ok("ping") => "接続確認",
                Ok(_) => return "未対応のメッセージ種別です。".to_owned(),
                Err(_) => return "メッセージ種別を読み取れません。".to_owned(),
            };
            format!("{kind}の必須項目または値の型が一致しません。")
        }
        serde_json::error::Category::Eof => "JSON が途中で途切れています。".to_owned(),
        _ => format!("JSON の形式が不正です（{}行{}列）。", error.line(), error.column()),
    }
}

pub type SharedState = Arc<RwLock<DaemonSharedState>>;

pub async fn join_device(
    server_url: &str,
    device_name: &str,
    code: &str,
) -> Result<(String, String), String> {
    use kancolle_protocol::{DeviceJoinRequest, DeviceJoinResponse};

    kancolle_protocol::validate_server_url(server_url)?;
    let request = DeviceJoinRequest::new(code, device_name)?;

    // 招待コードは一度しか使えないため、転送も自動再送もしない。
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "端末登録の通信を初期化できませんでした。")?;
    let url = format!("{}/api/v1/devices/join", server_url.trim_end_matches('/'));
    let response = client
        .post(url)
        .header(PROTOCOL_HEADER, CLOUD_HTTP_VERSION.to_string())
        .json(&request)
        .send()
        .await
        .map_err(|_| {
            "通信に失敗し、登録結果を確認できませんでした。招待コードは使用済みの可能性があります。"
        })?;
    let status = response.status();
    if status == reqwest::StatusCode::CONFLICT {
        let body = response.json::<Value>().await.unwrap_or(Value::Null);
        let message = match body["error"]["message"].as_str() {
            Some("Invite code is not_found") => "招待コードが無効です。",
            Some("Invite code is used") => "招待コードは使用済みです。",
            Some("Invite code is expired") => "招待コードの有効期限が切れています。",
            _ => "招待コードを利用できませんでした。",
        };
        return Err(message.to_owned());
    }
    if !status.is_success() {
        return Err(format!(
            "端末登録に失敗しました（HTTP {}）。",
            status.as_u16()
        ));
    }

    const INVALID_RESPONSE: &str =
        "端末登録の応答が不正です。招待コードは使用済みの可能性があります。";
    let device = response
        .json::<DeviceJoinResponse>()
        .await
        .map_err(|_| INVALID_RESPONSE)?;
    Ok((device.device_id, device.device_token))
}

pub async fn cloud_request(
    client: &Client,
    cfg: &LocalConfig,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    if cfg.server_url.is_empty() || cfg.device_token.is_empty() {
        return Err("serverUrl または deviceToken が未設定です".to_string());
    }
    kancolle_protocol::validate_server_url(&cfg.server_url)?;
    validate_device_token(&cfg.device_token)?;
    let url = format!("{}{}", cfg.server_url.trim_end_matches('/'), path);
    let mut req = client
        .request(method, &url)
        .header("Authorization", format!("Bearer {}", cfg.device_token))
        .header(PROTOCOL_HEADER, CLOUD_HTTP_VERSION.to_string());

    if let Some(b) = body {
        req = req.json(&b);
    }

    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(AUTH_ERROR.to_owned());
    }
    let json: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = json["error"]["message"]
            .as_str()
            .unwrap_or("サーバーエラー")
            .to_string();
        return Err(format!("HTTP {}: {}", status.as_u16(), msg));
    }
    Ok(json)
}

pub async fn run_ws_loop(
    base_dir: PathBuf,
    shared: SharedState,
    events_tx: broadcast::Sender<Change>,
    is_temporary: bool,
    mut reconnect_rx: watch::Receiver<u64>,
) {
    let mut backoff_sec = 2u64;
    loop {
        reconnect_rx.borrow_and_update();
        let cfg = shared.read().await.config.clone();
        let config_error = if cfg.server_url.is_empty() || cfg.device_token.is_empty() {
            Some("サーバー未設定")
        } else {
            kancolle_protocol::validate_server_url(&cfg.server_url)
                .and_then(|()| validate_device_token(&cfg.device_token))
                .err()
        };
        if let Some(error) = config_error {
            {
                let mut st = shared.write().await;
                st.connected = false;
                st.last_error = Some(error.to_string());
            }
            let _ = events_tx.send(Change::Daemon);
            if reconnect_rx.changed().await.is_err() {
                return;
            }
            backoff_sec = 2;
            continue;
        }

        let ws_base = cfg
            .server_url
            .trim_end_matches('/')
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        let ws_url = format!("{ws_base}/api/v1/ws");

        let Ok(mut req) = ws_url.into_client_request() else {
            {
                let mut st = shared.write().await;
                st.connected = false;
                st.last_error = Some("接続先 URL が不正です".to_string());
            }
            let _ = events_tx.send(Change::Daemon);
            if reconnect_rx.changed().await.is_err() {
                return;
            }
            backoff_sec = 2;
            continue;
        };
        if let Ok(auth_val) = format!("Bearer {}", cfg.device_token).parse() {
            req.headers_mut().insert("Authorization", auth_val);
        }
        if let Ok(proto_val) = CLOUD_WS_VERSION.to_string().parse() {
            req.headers_mut().insert(PROTOCOL_HEADER, proto_val);
        }

        let mut reconnect_requested = false;
        let connection = tokio::select! {
            res = reconnect_rx.changed() => {
                if res.is_err() { return; }
                backoff_sec = 2;
                continue;
            }
            result = connect_async(req) => result,
        };
        match connection {
            Ok((ws_stream, _)) => {
                let opened_at = tokio::time::Instant::now();
                let (mut write, mut read) = ws_stream.split();
                loop {
                    tokio::select! {
                        biased;
                        res = reconnect_rx.changed() => {
                            if res.is_err() {
                                return;
                            }
                            reconnect_requested = true;
                            let _ = write.close().await;
                            break;
                        }
                        msg_opt = read.next() => {
                            let Some(msg_res) = msg_opt else {
                                break;
                            };
                            match msg_res {
                                Ok(Message::Text(text)) => {
                                    let parsed = match serde_json::from_str::<ServerWsMessage>(&text) {
                                        Ok(message) => message,
                                        Err(error) => {
                                            let reason = parse_failure(&text, &error);
                                            let mut st = shared.write().await;
                                            let count = st.ws_parse_error.as_ref().map_or(1, |e| e.count.saturating_add(1));
                                            st.ws_parse_error = Some(WsParseError {
                                                count,
                                                occurred_at: std::time::SystemTime::now()
                                                    .duration_since(std::time::UNIX_EPOCH)
                                                    .unwrap_or_default().as_millis() as u64,
                                                reason,
                                            });
                                            let _ = events_tx.send(Change::Daemon);
                                            continue;
                                        }
                                    };
                                    match parsed {
                                        ServerWsMessage::Snapshot(snapshot) => {
                                            let mut st = shared.write().await;
                                            st.connected = true;
                                            st.last_error = None;
                                            st.snapshot = Some(snapshot);
                                            let _ = events_tx.send(Change::Daemon);
                                        }
                                        ServerWsMessage::TimersUpdated { revision, timers } => {
                                            let mut st = shared.write().await;
                                            if let Some(snap) = st.snapshot.as_mut() {
                                                snap.apply_timer_changes(revision, timers);
                                                let _ = events_tx.send(Change::Daemon);
                                            }
                                        }
                                        ServerWsMessage::SettingsUpdated { settings } => {
                                            let mut st = shared.write().await;
                                            if let Some(snap) = st.snapshot.as_mut() {
                                                snap.settings = settings;
                                            }
                                            let _ = events_tx.send(Change::Daemon);
                                        }
                                        ServerWsMessage::DiagnosticsUpdated { diagnostics } => {
                                            let mut st = shared.write().await;
                                            if let Some(snap) = st.snapshot.as_mut() {
                                                snap.diagnostics = diagnostics;
                                            }
                                            let _ = events_tx.send(Change::Daemon);
                                        }
                                        ServerWsMessage::Notification {
                                            kind,
                                            title,
                                            body,
                                            sound_kind,
                                            ..
                                        } => {
                                            if !is_temporary {
                                                let latest_cfg = shared.read().await.config.clone();
                                                let play_sound = !latest_cfg.local_notify.muted;
                                                let custom_sound =
                                                    latest_cfg.local_notify.sounds.get(sound_kind.as_str()).map(|s| s.as_str());
                                                let custom_icon =
                                                    latest_cfg.local_notify.icons.get(kind.as_str()).map(|s| s.as_str());
                                                let _ = send_notification(
                                                    &base_dir,
                                                    kind.as_str(),
                                                    &title,
                                                    &body,
                                                    play_sound,
                                                    custom_sound,
                                                    custom_icon,
                                                );
                                            }
                                        }
                                        ServerWsMessage::Ping { now } => {
                                            let pong = serde_json::to_string(&DaemonWsMessage::Pong { now })
                                                .expect("pong contains only a timestamp");
                                            let _ = write.send(Message::Text(pong.into())).await;
                                        }
                                    }
                                }
                                Ok(Message::Close(_)) | Err(_) => break,
                                _ => {}
                            }
                        }
                    }
                }
                if reconnect_requested {
                    backoff_sec = 2;
                    continue;
                }
                if opened_at.elapsed() >= Duration::from_secs(60) {
                    backoff_sec = 2;
                }
                {
                    let mut st = shared.write().await;
                    st.connected = false;
                }
                let _ = events_tx.send(Change::Daemon);
            }
            Err(err) => {
                let (error, wait_for_config) = match err {
                    WsError::Http(response) if matches!(response.status().as_u16(), 401 | 403) =>
                        (AUTH_ERROR.to_owned(), true),
                    WsError::Http(response) if matches!(response.status().as_u16(), 400 | 404 | 426) =>
                        (format!("接続先とバージョンを確認してください（HTTP {}）。", response.status()), true),
                    other => (other.to_string(), false),
                };
                {
                    let mut st = shared.write().await;
                    if st.connected || st.last_error.as_ref() != Some(&error) {
                        st.connected = false;
                        st.last_error = Some(error);
                        let _ = events_tx.send(Change::Daemon);
                    }
                }
                if wait_for_config {
                    if reconnect_rx.changed().await.is_err() { return; }
                    backoff_sec = 2;
                    continue;
                }
            }
        }

        tokio::select! {
            _ = sleep(Duration::from_secs(backoff_sec)) => {
                backoff_sec = (backoff_sec * 2).min(60);
            }
            res = reconnect_rx.changed() => {
                if res.is_err() {
                    break;
                }
                backoff_sec = 2;
            }
        }
    }
}
