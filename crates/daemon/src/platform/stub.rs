use super::AutostartStatus;
use std::path::Path;

pub fn play_sound_only(_base_dir: &Path, _kind: &str, _custom_sound: Option<&str>) -> Result<(), String> {
    Ok(())
}

pub fn send_notification(
    _base_dir: &Path,
    _kind: &str,
    _title: &str,
    _body: &str,
    _play_sound: bool,
    _custom_sound: Option<&str>,
    _custom_icon: Option<&str>,
) -> Result<(), String> {
    Ok(())
}

pub fn autostart_status() -> AutostartStatus {
    AutostartStatus {
        enabled: false,
        path_mismatch: false,
        registered_path: None,
        current_path: String::new(),
    }
}

pub fn enable_autostart() -> Result<(), String> {
    Ok(())
}

pub fn disable_autostart() -> Result<(), String> {
    Ok(())
}

pub fn open_directory(_path: &Path) -> Result<(), String> {
    Ok(())
}
