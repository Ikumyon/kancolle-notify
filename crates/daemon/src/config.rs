pub use kancolle_protocol::{LocalConfig, LocalNotifyConfig, RuntimeState};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub fn app_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn config_path(base_dir: &Path) -> PathBuf {
    base_dir.join("config.json")
}

pub fn runtime_path(base_dir: &Path) -> PathBuf {
    base_dir.join("runtime.json")
}

pub fn load_config(base_dir: &Path) -> LocalConfig {
    read_config(base_dir).unwrap_or_default()
}

pub fn read_config(base_dir: &Path) -> Result<LocalConfig, String> {
    match fs::read_to_string(config_path(base_dir)) {
        Ok(raw) => serde_json::from_str(&raw).map_err(|_| "config.json の形式が不正です。".to_owned()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(LocalConfig::default()),
        Err(e) => Err(format!("config.json を読み込めませんでした。{e}")),
    }
}

pub fn validate_device_token(token: &str) -> Result<(), &'static str> {
    // サーバーの JavaScript の String.length と同じ単位で判定する。
    if !(16..=256).contains(&token.encode_utf16().count()) {
        return Err("認証トークンは16～256文字で入力してください。");
    }
    Ok(())
}

pub fn save_config(base_dir: &Path, cfg: &LocalConfig) -> Result<(), String> {
    let path = config_path(base_dir);
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    // 書き込み途中の失敗で既存の接続設定を失わないよう、同じディレクトリで置換する。
    let temp = base_dir.join(format!(".config-{}.tmp", rand::random::<u64>()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(|e| e.to_string())?;
    let result = file.write_all(json.as_bytes()).and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(e.to_string());
    }
    Ok(())
}

pub fn load_runtime(base_dir: &Path) -> Option<RuntimeState> {
    let path = runtime_path(base_dir);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_runtime(base_dir: &Path, state: &RuntimeState) -> Result<(), String> {
    let path = runtime_path(base_dir);
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

pub fn remove_runtime(base_dir: &Path) {
    let _ = fs::remove_file(runtime_path(base_dir));
}

const DEFAULT_ICONS: &[(&str, &[u8])] = &[
    ("akashi.png", include_bytes!("../assets/icons/akashi.png")),
    ("build.png", include_bytes!("../assets/icons/build.png")),
    ("default.png", include_bytes!("../assets/icons/default.png")),
    ("expedition.png", include_bytes!("../assets/icons/expedition.png")),
    ("fatigue.png", include_bytes!("../assets/icons/fatigue.png")),
    ("repair.png", include_bytes!("../assets/icons/repair.png")),
];

pub fn ensure_asset_dirs(base_dir: &Path) {
    let icons_dir = base_dir.join("icons");
    let _ = fs::create_dir_all(&icons_dir);
    let sounds_dir = base_dir.join("sounds");
    let _ = fs::create_dir_all(&sounds_dir);

    for (name, bytes) in DEFAULT_ICONS {
        let target = icons_dir.join(name);
        if !target.exists() {
            let _ = fs::write(target, bytes);
        }
    }
}
