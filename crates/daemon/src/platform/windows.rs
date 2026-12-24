use super::{resolve_icon_path, resolve_sound_path, AutostartStatus};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri_winrt_notification::{Duration, IconCrop, Sound, Toast};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const AUMID_KEY: &str = r"HKCU\Software\Classes\AppUserModelId\kancolle.notify";
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "KancolleNotifyDaemon";
static CUSTOM_APPID: OnceLock<AtomicBool> = OnceLock::new();

fn play_wav_async(path: &Path) {
    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_FILENAME: u32 = 0x0002_0000;

    #[link(name = "winmm")]
    extern "system" {
        fn PlaySoundW(pszSound: *const u16, hmod: isize, fdwSound: u32) -> i32;
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        PlaySoundW(wide.as_ptr(), 0, SND_ASYNC | SND_FILENAME | SND_NODEFAULT);
    }
}

pub fn play_sound_only(base_dir: &Path, kind: &str, custom_sound: Option<&str>) -> Result<(), String> {
    let Some(wav) = resolve_sound_path(base_dir, kind, custom_sound) else {
        return Err("音声ファイルが見つかりません".to_string());
    };
    play_wav_async(&wav);
    Ok(())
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
    let custom = CUSTOM_APPID.get_or_init(|| AtomicBool::new(query_custom_appid()));
    let app_id = if custom.load(Ordering::Relaxed) {
        "kancolle.notify"
    } else {
        Toast::POWERSHELL_APP_ID
    };

    let mut toast = Toast::new(app_id)
        .title(title)
        .text1(body)
        .duration(Duration::Short);

    if let Some(icon) = resolve_icon_path(base_dir, kind, custom_icon) {
        toast = toast.icon(&icon, IconCrop::Square, "icon");
    }

    if play_sound {
        if let Some(wav) = resolve_sound_path(base_dir, kind, custom_sound) {
            play_wav_async(&wav);
            toast = toast.sound(None);
        } else {
            toast = toast.sound(Some(Sound::Default));
        }
    } else {
        toast = toast.sound(None);
    }

    toast.show().map_err(|e| e.to_string())
}

pub fn is_custom_appid_enabled() -> bool {
    let enabled = query_custom_appid();
    CUSTOM_APPID
        .get_or_init(|| AtomicBool::new(enabled))
        .store(enabled, Ordering::Relaxed);
    enabled
}

fn query_custom_appid() -> bool {
    Command::new("reg")
        .args(["query", AUMID_KEY, "/v", "DisplayName"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn enable_custom_appid(base_dir: &Path) -> Result<(), String> {
    let icon_target = resolve_icon_path(base_dir, "default", None)
        .or_else(|| {
            let gui = base_dir.join("kancolle-gui.exe");
            gui.exists().then_some(gui)
        })
        .or_else(|| std::env::current_exe().ok())
        .unwrap_or_else(|| base_dir.to_path_buf());

    let out1 = Command::new("reg")
        .args(["add", AUMID_KEY, "/v", "DisplayName", "/t", "REG_SZ", "/d", "艦これ通知", "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if !out1.status.success() {
        return Err("DisplayName の登録に失敗しました".to_string());
    }
    if let Some(cached) = CUSTOM_APPID.get() {
        cached.store(true, Ordering::Relaxed);
    }

    let out2 = Command::new("reg")
        .args([
            "add",
            AUMID_KEY,
            "/v",
            "IconUri",
            "/t",
            "REG_SZ",
            "/d",
            &icon_target.to_string_lossy(),
            "/f",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if !out2.status.success() {
        return Err("IconUri の登録に失敗しました".to_string());
    }
    Ok(())
}

pub fn disable_custom_appid() -> Result<(), String> {
    let result = Command::new("reg")
        .args(["delete", AUMID_KEY, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    if result.is_ok_and(|output| output.status.success()) {
        if let Some(cached) = CUSTOM_APPID.get() {
            cached.store(false, Ordering::Relaxed);
        }
    }
    Ok(())
}

pub fn autostart_status() -> AutostartStatus {
    let current_path = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    let output = Command::new("reg")
        .args(["query", RUN_KEY, "/v", RUN_VALUE])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    let Ok(out) = output else {
        return AutostartStatus {
            enabled: false,
            path_mismatch: false,
            registered_path: None,
            current_path,
        };
    };

    if !out.status.success() {
        return AutostartStatus {
            enabled: false,
            path_mismatch: false,
            registered_path: None,
            current_path,
        };
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let expected = format!("\"{current_path}\" start");
    let registered_line = stdout
        .lines()
        .find(|l| l.contains(RUN_VALUE))
        .map(|l| l.trim().to_string());
    let path_mismatch = registered_line
        .as_ref()
        .map(|l| !l.contains(&expected))
        .unwrap_or(false);

    AutostartStatus {
        enabled: true,
        path_mismatch,
        registered_path: registered_line,
        current_path,
    }
}

pub fn enable_autostart() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let val = format!("\"{}\" start", exe.to_string_lossy());
    let out = Command::new("reg")
        .args(["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", &val, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("自動起動の登録に失敗しました".to_string());
    }
    Ok(())
}

pub fn disable_autostart() -> Result<(), String> {
    let _ = Command::new("reg")
        .args(["delete", RUN_KEY, "/v", RUN_VALUE, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    Ok(())
}

pub fn open_directory(path: &Path) -> Result<(), String> {
    Command::new("explorer")
        .arg(path)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("フォルダを開けませんでした: {e}"))?;
    Ok(())
}
