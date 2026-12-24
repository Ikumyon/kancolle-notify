mod cloudflare;
mod deploy_local;
mod server;

use crate::server::{build_setup_router, SetupAppState};
use rand::Rng;
use reqwest::Client;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicUsize;
use std::sync::Arc;
use tokio::net::TcpListener;

fn generate_token() -> String {
    let mut rng = rand::rng();
    let bytes: [u8; 24] = rng.random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn open_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("cmd")
            .args(["/C", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("xdg-open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let default_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
        .join("kancolle-notify");

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("failed to bind 127.0.0.1:0");
    let port = listener.local_addr().unwrap().port();
    let token = generate_token();
    let url = format!("http://127.0.0.1:{port}/?token={token}");

    println!("kancolle-setup を起動しました: {url}");
    open_browser(&url);

    let router = build_setup_router(SetupAppState {
        token,
        default_dir,
        http_client: Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("接続を初期化できませんでした"),
        sse_clients: Arc::new(AtomicUsize::new(0)),
    });

    let _ = axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
}
