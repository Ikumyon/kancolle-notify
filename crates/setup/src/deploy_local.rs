use kancolle_protocol::{is_pid_alive, LocalConfig, LocalNotifyConfig, RuntimeState};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::Duration;
use zip::ZipArchive;

pub fn read_existing_config(target_dir: &Path) -> Option<LocalConfig> {
    let raw = fs::read_to_string(target_dir.join("config.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn stop_running_daemon(target_dir: &Path) -> bool {
    let rt_path = target_dir.join("runtime.json");
    let Ok(raw) = fs::read_to_string(&rt_path) else {
        return false;
    };
    let Ok(rt) = serde_json::from_str::<RuntimeState>(&raw) else {
        let _ = fs::remove_file(&rt_path);
        return false;
    };
    if !is_pid_alive(rt.pid) {
        let _ = fs::remove_file(&rt_path);
        return false;
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill")
            .args(["/F", "/PID", &rt.pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-15", &rt.pid.to_string()])
            .output();
    }
    let _ = fs::remove_file(&rt_path);
    sleep(Duration::from_millis(300));
    true
}

pub fn start_daemon(target_dir: &Path) {
    #[cfg(windows)]
    let daemon_name = "kancolle-daemon.exe";
    #[cfg(not(windows))]
    let daemon_name = "kancolle-daemon";

    let exe = target_dir.join(daemon_name);
    if !exe.exists() {
        return;
    }
    let mut cmd = Command::new(exe);
    cmd.arg("start")
        .current_dir(target_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let _ = cmd.spawn();
}

pub fn extract_zip_idempotent(zip_bytes: &[u8], dest_dir: &Path) -> Result<(), String> {
    let parent = dest_dir.parent().unwrap_or(dest_dir);
    let staging = parent.join(format!(".staging-{}", std::process::id()));
    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    let reader = Cursor::new(zip_bytes);
    let mut archive = ZipArchive::new(reader).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel_path) = file.enclosed_name() else {
            continue;
        };
        let out_path = staging.join(rel_path);
        if file.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
        } else {
            if let Some(p) = out_path.parent() {
                fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            let mut out_file = fs::File::create(&out_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut file, &mut out_file).map_err(|e| e.to_string())?;
        }
    }

    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    copy_dir_all(&staging, dest_dir)?;
    let _ = fs::remove_dir_all(&staging);
    Ok(())
}

pub fn deploy_embedded_local(
    target_dir: &Path,
    with_ext: bool,
    with_desktop: bool,
    ext_zip: &[u8],
    desktop_zip: &[u8],
) -> Result<(), String> {
    if with_ext {
        if ext_zip.is_empty() {
            return Err("このセットアップバイナリには拡張機能アセットが内蔵されていません".to_string());
        }
        extract_zip_idempotent(ext_zip, &target_dir.join("extension"))?;
    }
    if with_desktop {
        if desktop_zip.is_empty() {
            return Err("このセットアップバイナリにはデスクトップアセットが内蔵されていません".to_string());
        }
        let was_running = stop_running_daemon(target_dir);
        extract_zip_idempotent(desktop_zip, target_dir)?;
        if was_running {
            start_daemon(target_dir);
        }
    }
    Ok(())
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ty = entry.file_type().map_err(|e| e.to_string())?;
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn write_portable_configs(
    target_dir: &Path,
    server_url: &str,
    device_id: &str,
    device_token: &str,
    with_extension: bool,
) -> Result<(), String> {
    fs::create_dir_all(target_dir).map_err(|e| e.to_string())?;
    let local_notify = read_existing_config(target_dir)
        .map(|c| c.local_notify)
        .unwrap_or_else(LocalNotifyConfig::default);
    let config = LocalConfig {
        server_url: server_url.to_string(),
        device_id: device_id.to_string(),
        device_token: device_token.to_string(),
        local_notify,
    };
    fs::write(
        target_dir.join("config.json"),
        serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    if with_extension {
        let ext_dir = target_dir.join("extension");
        fs::create_dir_all(&ext_dir).map_err(|e| e.to_string())?;
        let init_cfg = serde_json::json!({
            "serverUrl": server_url,
            "deviceToken": device_token
        });
        fs::write(
            ext_dir.join("initial-config.json"),
            serde_json::to_string_pretty(&init_cfg).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
