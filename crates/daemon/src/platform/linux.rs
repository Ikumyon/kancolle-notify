use super::{resolve_icon_path, resolve_sound_path, AutostartStatus};
use notify_rust::Notification;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn play_wav_linux(path: &Path) -> bool {
    let players = ["pw-play", "paplay", "aplay", "canberra-gtk-play"];
    for player in players {
        let mut cmd = Command::new(player);
        if player == "canberra-gtk-play" {
            cmd.arg("-f");
        }
        cmd.arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Ok(mut child) = cmd.spawn() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return true;
        }
    }
    false
}

pub fn play_sound_only(base_dir: &Path, kind: &str, custom_sound: Option<&str>) -> Result<(), String> {
    let Some(wav) = resolve_sound_path(base_dir, kind, custom_sound) else {
        return Err("音声ファイルが見つかりません".to_string());
    };
    if play_wav_linux(&wav) {
        Ok(())
    } else {
        Err("再生可能なオーディオプレイヤーが見つかりません".to_string())
    }
}

pub fn send_notification(
    base_dir: &Path,
    kind: &str,
    title: &str,
    body: &str,
    play_sound: bool,
    custom_sound: Option<&str>,
    custom_icon: Option<&str>,
) -> Result<(), String> {
    let mut notif = Notification::new();
    notif.summary(title).body(body).appname("艦これ通知");

    if let Some(icon) = resolve_icon_path(base_dir, kind, custom_icon) {
        notif.icon(&icon.to_string_lossy());
    }

    if play_sound {
        if let Some(wav) = resolve_sound_path(base_dir, kind, custom_sound) {
            play_wav_linux(&wav);
        } else {
            notif.sound_name("message-new-instant");
        }
    }

    notif.show().map(|_| ()).map_err(|e| e.to_string())
}

fn autostart_file_path() -> PathBuf {
    let config_home = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
            PathBuf::from(home).join(".config")
        });
    config_home.join("autostart").join("kancolle-daemon.desktop")
}

pub fn autostart_status() -> AutostartStatus {
    let current_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let path = autostart_file_path();
    if !path.exists() {
        return AutostartStatus {
            enabled: false,
            path_mismatch: false,
            registered_path: None,
            current_path,
        };
    }
    let content = fs::read_to_string(&path).unwrap_or_default();
    let exec_line = content
        .lines()
        .find(|l| l.starts_with("Exec="))
        .map(|l| l.trim_start_matches("Exec=").to_string());
    let expected = format!("\"{current_path}\" start");
    let path_mismatch = exec_line.as_ref().map(|e| e != &expected).unwrap_or(true);
    AutostartStatus {
        enabled: true,
        path_mismatch,
        registered_path: exec_line,
        current_path,
    }
}

pub fn enable_autostart() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let path = autostart_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=Kancolle Notify Daemon\nExec=\"{}\" start\nHidden=false\nNoDisplay=false\nX-GNOME-Autostart-enabled=true\n",
        exe.to_string_lossy()
    );
    fs::write(path, content).map_err(|e| e.to_string())
}

pub fn disable_autostart() -> Result<(), String> {
    let path = autostart_file_path();
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn open_directory(path: &Path) -> Result<(), String> {
    Command::new("xdg-open")
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("フォルダを開けませんでした: {e}"))?;
    Ok(())
}
