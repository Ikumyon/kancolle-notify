#[cfg(windows)]
mod windows;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(not(any(windows, target_os = "linux")))]
mod stub;

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub enabled: bool,
    pub path_mismatch: bool,
    pub registered_path: Option<String>,
    pub current_path: String,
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
    #[cfg(windows)]
    return windows::send_notification(base_dir, kind, title, body, play_sound, custom_sound, custom_icon);
    #[cfg(target_os = "linux")]
    return linux::send_notification(base_dir, kind, title, body, play_sound, custom_sound, custom_icon);
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::send_notification(base_dir, kind, title, body, play_sound, custom_sound, custom_icon);
}

pub fn play_sound_only(base_dir: &Path, kind: &str, custom_sound: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    return windows::play_sound_only(base_dir, kind, custom_sound);
    #[cfg(target_os = "linux")]
    return linux::play_sound_only(base_dir, kind, custom_sound);
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::play_sound_only(base_dir, kind, custom_sound);
}

pub fn autostart_status() -> AutostartStatus {
    #[cfg(windows)]
    return windows::autostart_status();
    #[cfg(target_os = "linux")]
    return linux::autostart_status();
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::autostart_status();
}

pub fn enable_autostart() -> Result<(), String> {
    #[cfg(windows)]
    return windows::enable_autostart();
    #[cfg(target_os = "linux")]
    return linux::enable_autostart();
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::enable_autostart();
}

pub fn disable_autostart() -> Result<(), String> {
    #[cfg(windows)]
    return windows::disable_autostart();
    #[cfg(target_os = "linux")]
    return linux::disable_autostart();
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::disable_autostart();
}

pub fn is_custom_appid_enabled() -> bool {
    #[cfg(windows)]
    return windows::is_custom_appid_enabled();
    #[cfg(not(windows))]
    return true;
}

pub fn enable_custom_appid(base_dir: &Path) -> Result<(), String> {
    #[cfg(windows)]
    return windows::enable_custom_appid(base_dir);
    #[cfg(not(windows))]
    {
        let _ = base_dir;
        Ok(())
    }
}

pub fn disable_custom_appid() -> Result<(), String> {
    #[cfg(windows)]
    return windows::disable_custom_appid();
    #[cfg(not(windows))]
    Ok(())
}

pub fn open_directory(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    return windows::open_directory(path);
    #[cfg(target_os = "linux")]
    return linux::open_directory(path);
    #[cfg(not(any(windows, target_os = "linux")))]
    return stub::open_directory(path);
}

pub fn resolve_icon_path(base_dir: &Path, kind: &str, custom: Option<&str>) -> Option<PathBuf> {
    if let Some(c) = custom {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
        let rel = base_dir.join(c);
        if rel.exists() {
            return Some(rel);
        }
    }
    let candidates = [
        format!("icons/{kind}.png"),
        format!("icons/{kind}.ico"),
        "icons/default.png".to_string(),
        "icons/app.png".to_string(),
        "icons/app.ico".to_string(),
        "icon.ico".to_string(),
        "icon.png".to_string(),
    ];
    for c in candidates {
        let p = base_dir.join(c);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

pub fn resolve_sound_path(base_dir: &Path, kind: &str, custom: Option<&str>) -> Option<PathBuf> {
    if let Some(c) = custom {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
        let rel = base_dir.join(c);
        if rel.exists() {
            return Some(rel);
        }
    }
    let candidates = [
        format!("sounds/{kind}.wav"),
        format!("sounds/{kind}.WAV"),
        "sounds/default.wav".to_string(),
        "sounds/default.WAV".to_string(),
        "default.wav".to_string(),
    ];
    for c in candidates {
        let p = base_dir.join(c);
        if p.exists() {
            return Some(p);
        }
    }
    None
}
