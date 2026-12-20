#![cfg_attr(windows, windows_subsystem = "windows")]

use kancolle_protocol::{is_pid_alive, LocalConfig, RuntimeState};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

fn app_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn read_runtime(base_dir: &Path) -> Option<RuntimeState> {
    let path = base_dir.join("runtime.json");
    let raw = fs::read_to_string(&path).ok()?;
    let rt: RuntimeState = serde_json::from_str(&raw).ok()?;
    if is_pid_alive(rt.pid) {
        Some(rt)
    } else {
        let _ = fs::remove_file(&path);
        None
    }
}

fn read_app_window_mode(base_dir: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(base_dir.join("config.json")) else {
        return false;
    };
    serde_json::from_str::<LocalConfig>(&raw)
        .map(|c| c.local_notify.app_window_mode)
        .unwrap_or(false)
}

fn open_url(url: &str, app_window_mode: bool) {
    if app_window_mode {
        #[cfg(windows)]
        let candidates = ["msedge", "chrome", "brave"];
        #[cfg(not(windows))]
        let candidates = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"];

        for bin in candidates {
            if Command::new(bin)
                .arg(format!("--app={url}"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok()
            {
                return;
            }
        }
    }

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

fn main() {
    let base_dir = app_dir();
    let app_window_mode = read_app_window_mode(&base_dir);

    if let Some(rt) = read_runtime(&base_dir) {
        open_url(&format!("http://127.0.0.1:{}/?token={}", rt.port, rt.token), app_window_mode);
        return;
    }

    #[cfg(windows)]
    let daemon_name = "kancolle-daemon.exe";
    #[cfg(not(windows))]
    let daemon_name = "kancolle-daemon";

    let daemon_path = base_dir.join(daemon_name);
    let mut cmd = Command::new(&daemon_path);
    cmd.args(["run", "--temporary"])
        .current_dir(&base_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    if cmd.spawn().is_err() {
        return;
    }

    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Some(rt) = read_runtime(&base_dir) {
            open_url(&format!("http://127.0.0.1:{}/?token={}", rt.port, rt.token), app_window_mode);
            return;
        }
        sleep(Duration::from_millis(100));
    }
}
