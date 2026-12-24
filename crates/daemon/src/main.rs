mod cloud;
mod config;
mod local_server;
mod platform;
mod process;

use crate::cloud::{cloud_request, run_ws_loop, DaemonSharedState};
use crate::config::{
    app_dir, ensure_asset_dirs, load_config, remove_runtime, save_config, save_runtime,
    RuntimeState,
};
use crate::local_server::{build_router, LocalAppState};
use crate::platform::{
    autostart_status, disable_autostart, disable_custom_appid, enable_autostart,
    enable_custom_appid, is_custom_appid_enabled,
};
use crate::process::{read_active_runtime, start_daemon_detached, stop_daemon};
use rand::Rng;
use reqwest::{Client, Method};
use std::sync::atomic::AtomicUsize;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, watch, Notify, RwLock};

fn cloud_client() -> Client {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("通知サーバーへの接続を初期化できませんでした")
}

fn generate_token() -> String {
    let mut rng = rand::rng();
    let bytes: [u8; 24] = rng.random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn refresh_daemon(base_dir: &std::path::Path, target: &str) {
    let Some(rt) = read_active_runtime(base_dir) else {
        return;
    };
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .expect("ローカル接続の準備に失敗しました");
    let result = client
        .post(format!("http://127.0.0.1:{}/local/v1/reload/{target}", rt.port))
        .header("X-Local-Token", rt.token)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status);
    if let Err(e) = result {
        eprintln!("設定は保存しましたが常駐プロセスへの反映に失敗しました。{e}");
        std::process::exit(1);
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let args: Vec<String> = std::env::args().collect();
    let sub = args.get(1).map(|s| s.as_str()).unwrap_or("run");
    let base_dir = app_dir();

    match sub {
        "run" => {
            let is_temporary = args.iter().any(|a| a == "--temporary");
            if let Some(existing) = read_active_runtime(&base_dir) {
                if existing.pid != std::process::id() {
                    eprintln!("Already running (PID {})", existing.pid);
                    std::process::exit(1);
                }
            }

            ensure_asset_dirs(&base_dir);

            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .expect("failed to bind 127.0.0.1:0");
            let port = listener.local_addr().unwrap().port();
            let token = generate_token();
            let mode = if is_temporary { "temporary" } else { "daemon" }.to_string();
            let pid = std::process::id();

            let _ = save_runtime(
                &base_dir,
                &RuntimeState {
                    pid,
                    port,
                    token: token.clone(),
                    mode: mode.clone(),
                },
            );

            let shared = Arc::new(RwLock::new(DaemonSharedState {
                config: load_config(&base_dir),
                connected: false,
                mode,
                pid,
                last_error: None,
                ws_parse_error: None,
                snapshot: None,
            }));
            let (events_tx, _) = broadcast::channel(64);
            let (reconnect_tx, reconnect_rx) = watch::channel(0u64);
            let shutdown_notify = Arc::new(Notify::new());

            tokio::spawn(run_ws_loop(
                base_dir.clone(),
                shared.clone(),
                events_tx.clone(),
                is_temporary,
                reconnect_rx,
            ));

            let app_state = LocalAppState {
                config_lock: Arc::new(tokio::sync::Mutex::new(())),
                base_dir: base_dir.clone(),
                token,
                port,
                is_temporary,
                shared,
                events_tx,
                reconnect_tx,
                shutdown_notify: shutdown_notify.clone(),
                http_client: cloud_client(),
                sse_clients: Arc::new(AtomicUsize::new(0)),
            };
            let router = build_router(app_state);

            let server = axum::serve(listener, router).with_graceful_shutdown(async move {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {}
                    _ = shutdown_notify.notified() => {}
                }
            });
            let _ = server.await;
            remove_runtime(&base_dir);
        }
        "start" => {
            if let Err(e) = start_daemon_detached(&base_dir) {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        "stop" => {
            if let Err(e) = stop_daemon(&base_dir) {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        "status" => {
            let rt = read_active_runtime(&base_dir);
            let cfg = load_config(&base_dir);
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "running": rt.is_some(),
                    "runtime": rt,
                    "serverUrl": cfg.server_url,
                }))
                .unwrap_or_default()
            );
        }
        "offset" => {
            let cfg = load_config(&base_dir);
            let client = cloud_client();
            if let Some(sec_str) = args.get(2) {
                let sec: i64 = sec_str.parse().expect("invalid offset seconds");
                match cloud_request(
                    &client,
                    &cfg,
                    Method::PATCH,
                    "/api/v1/settings",
                    Some(serde_json::json!({ "offsetSec": sec })),
                )
                .await
                {
                    Ok(v) => println!("{v}"),
                    Err(e) => {
                        eprintln!("{e}");
                        std::process::exit(1);
                    }
                }
            } else {
                match cloud_request(&client, &cfg, Method::GET, "/api/v1/settings", None).await {
                    Ok(v) => println!("{v}"),
                    Err(e) => {
                        eprintln!("{e}");
                        std::process::exit(1);
                    }
                }
            }
        }
        "test" => {
            let cfg = load_config(&base_dir);
            let client = cloud_client();
            match cloud_request(
                &client,
                &cfg,
                Method::POST,
                "/api/v1/notify/test",
                Some(serde_json::json!({ "provider": "all" })),
            )
            .await
            {
                Ok(v) => println!("{v}"),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }
        "appid" => {
            let action = args.get(2).map(|s| s.as_str()).unwrap_or("status");
            match action {
                "enable" => {
                    ensure_asset_dirs(&base_dir);
                    enable_custom_appid(&base_dir).unwrap();
                }
                "disable" => disable_custom_appid().unwrap(),
                _ => println!("{}", serde_json::json!({ "enabled": is_custom_appid_enabled() })),
            }
            if matches!(action, "enable" | "disable") {
                refresh_daemon(&base_dir, "appid").await;
            }
        }
        "autostart" => {
            let action = args.get(2).map(|s| s.as_str()).unwrap_or("status");
            match action {
                "enable" | "on" => enable_autostart().unwrap(),
                "disable" | "off" => disable_autostart().unwrap(),
                _ => println!("{}", serde_json::to_string_pretty(&autostart_status()).unwrap()),
            }
            if matches!(action, "enable" | "on" | "disable" | "off") {
                refresh_daemon(&base_dir, "autostart").await;
            }
        }
        "config" => {
            let mut cfg = load_config(&base_dir);
            let action = args.get(2).map(|s| s.as_str()).unwrap_or("get");
            if action == "set" {
                let previous = cfg.clone();
                let key = args.get(3).map(|s| s.as_str()).unwrap_or("");
                let val = args.get(4).cloned().unwrap_or_default();
                match key {
                    "serverUrl" | "server_url" => cfg.server_url = val,
                    "deviceToken" | "device_token" => {
                        let token = val.trim();
                        if let Err(error) = crate::config::validate_device_token(token) {
                            eprintln!("{error}");
                            std::process::exit(1);
                        }
                        cfg.device_token = token.to_owned();
                    }
                    "muted" => cfg.local_notify.muted = val == "true",
                    _ => {}
                }
                if previous != cfg {
                    save_config(&base_dir, &cfg).unwrap();
                    refresh_daemon(&base_dir, "config").await;
                }
            }
            println!("{}", serde_json::to_string_pretty(&cfg).unwrap());
        }
        _ => {
            println!("Usage: kancolle-daemon <run|start|stop|status|offset|test|appid|autostart|config>");
        }
    }
}
