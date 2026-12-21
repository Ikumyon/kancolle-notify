use crate::config::{load_config, validate_device_token, LocalConfig};
use crate::platform::send_notification;
use futures_util::{SinkExt, StreamExt};
use kancolle_protocol::{CLOUD_HTTP_VERSION, PROTOCOL_HEADER};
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

const AUTH_ERROR: &str = "クラウド認証に失敗しました（HTTP 401）。「ローカル・OS統合」でサーバー URL と認証トークンを確認し、「保存して再接続」を押してください。";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSharedState {
    pub connected: bool,
    pub mode: String,
    pub pid: u32,
    pub last_error: Option<String>,
    pub snapshot: Option<Value>,
}

pub type SharedState = Arc<RwLock<DaemonSharedState>>;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerWsMessage {
    Snapshot {
        revision: u64,
        now: u64,
        settings: Value,
        timers: Value,
        diagnostics: Value,
    },
    Notification {
        kind: String,
        title: String,
        body: String,
        #[serde(rename = "soundKind")]
        sound_kind: String,
        #[serde(rename = "occurredAt")]
        _occurred_at: u64,
    },
    TimersUpdated {
        revision: u64,
        timers: Value,
    },
    SettingsUpdated {
        settings: Value,
    },
    DiagnosticsUpdated {
        diagnostics: Value,
    },
    Ping {
        now: u64,
    },
}

pub async fn join_device(
    server_url: &str,
    device_name: &str,
    code: &str,
) -> Result<(String, String), String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct JoinedDevice {
        device_id: String,
        device_token: String,
    }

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
        .json(&serde_json::json!({ "deviceName": device_name, "code": code }))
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
        .json::<JoinedDevice>()
        .await
        .map_err(|_| INVALID_RESPONSE)?;
    if device.device_id.trim().is_empty()
        || device.device_id.chars().any(char::is_control)
        || validate_device_token(&device.device_token).is_err()
        || !device.device_token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(INVALID_RESPONSE.to_owned());
    }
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
    events_tx: broadcast::Sender<String>,
    is_temporary: bool,
    mut reconnect_rx: watch::Receiver<u64>,
) {
    let mut backoff_sec = 2u64;
    loop {
        reconnect_rx.borrow_and_update();
        let cfg = load_config(&base_dir);
        let config_error = if cfg.server_url.is_empty() || cfg.device_token.is_empty() {
            Some("サーバー未設定")
        } else {
            validate_device_token(&cfg.device_token).err()
        };
        if let Some(error) = config_error {
            {
                let mut st = shared.write().await;
                st.connected = false;
                st.last_error = Some(error.to_string());
            }
            let _ = events_tx.send("state".to_string());
            tokio::select! {
                _ = sleep(Duration::from_secs(5)) => {}
                res = reconnect_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                    backoff_sec = 2;
                }
            }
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
            let _ = events_tx.send("state".to_string());
            tokio::select! {
                _ = sleep(Duration::from_secs(5)) => {}
                res = reconnect_rx.changed() => {
                    if res.is_err() {
                        break;
                    }
                    backoff_sec = 2;
                }
            }
            continue;
        };
        if let Ok(auth_val) = format!("Bearer {}", cfg.device_token).parse() {
            req.headers_mut().insert("Authorization", auth_val);
        }
        if let Ok(proto_val) = CLOUD_HTTP_VERSION.to_string().parse() {
            req.headers_mut().insert(PROTOCOL_HEADER, proto_val);
        }

        let mut reconnect_requested = false;
        match connect_async(req).await {
            Ok((ws_stream, _)) => {
                backoff_sec = 2;
                {
                    let mut st = shared.write().await;
                    st.connected = true;
                    st.last_error = None;
                }
                let _ = events_tx.send("state".to_string());

                let (mut write, mut read) = ws_stream.split();
                loop {
                    tokio::select! {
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
                                    if let Ok(parsed) = serde_json::from_str::<ServerWsMessage>(&text) {
                                        match parsed {
                                            ServerWsMessage::Snapshot {
                                                revision,
                                                now,
                                                settings,
                                                timers,
                                                diagnostics,
                                            } => {
                                                let mut st = shared.write().await;
                                                st.snapshot = Some(serde_json::json!({
                                                    "revision": revision,
                                                    "now": now,
                                                    "settings": settings,
                                                    "timers": timers,
                                                    "diagnostics": diagnostics,
                                                }));
                                                let _ = events_tx.send("snapshot".to_string());
                                            }
                                            ServerWsMessage::TimersUpdated { revision, timers } => {
                                                let mut st = shared.write().await;
                                                if let Some(snap) = st.snapshot.as_mut() {
                                                    snap["revision"] = Value::from(revision);
                                                    snap["timers"] = timers;
                                                }
                                                let _ = events_tx.send("timers".to_string());
                                            }
                                            ServerWsMessage::SettingsUpdated { settings } => {
                                                let mut st = shared.write().await;
                                                if let Some(snap) = st.snapshot.as_mut() {
                                                    snap["settings"] = settings;
                                                }
                                                let _ = events_tx.send("settings".to_string());
                                            }
                                            ServerWsMessage::DiagnosticsUpdated { diagnostics } => {
                                                let mut st = shared.write().await;
                                                if let Some(snap) = st.snapshot.as_mut() {
                                                    snap["diagnostics"] = diagnostics;
                                                }
                                                let _ = events_tx.send("diagnostics".to_string());
                                            }
                                            ServerWsMessage::Notification {
                                                kind,
                                                title,
                                                body,
                                                sound_kind,
                                                ..
                                            } => {
                                                if !is_temporary {
                                                    let latest_cfg = load_config(&base_dir);
                                                    let play_sound = !latest_cfg.local_notify.muted;
                                                    let custom_sound =
                                                        latest_cfg.local_notify.sounds.get(&sound_kind).map(|s| s.as_str());
                                                    let custom_icon =
                                                        latest_cfg.local_notify.icons.get(&kind).map(|s| s.as_str());
                                                    let _ = send_notification(
                                                        &base_dir,
                                                        &kind,
                                                        &title,
                                                        &body,
                                                        play_sound,
                                                        custom_sound,
                                                        custom_icon,
                                                    );
                                                }
                                                let _ = events_tx.send("notification".to_string());
                                            }
                                            ServerWsMessage::Ping { now } => {
                                                let pong = serde_json::json!({ "type": "pong", "now": now }).to_string();
                                                let _ = write.send(Message::Text(pong.into())).await;
                                            }
                                        }
                                    }
                                }
                                Ok(Message::Close(_)) | Err(_) => break,
                                _ => {}
                            }
                        }
                    }
                }
                {
                    let mut st = shared.write().await;
                    st.connected = false;
                }
                let _ = events_tx.send("state".to_string());
            }
            Err(err) => {
                let mut st = shared.write().await;
                st.connected = false;
                st.last_error = Some(match err {
                    WsError::Http(response) if response.status().as_u16() == 401 => AUTH_ERROR.to_owned(),
                    other => other.to_string(),
                });
                let _ = events_tx.send("state".to_string());
            }
        }

        if reconnect_requested {
            backoff_sec = 2;
            continue;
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
