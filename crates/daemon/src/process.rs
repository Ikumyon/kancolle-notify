use crate::config::{load_runtime, remove_runtime, RuntimeState};
pub use kancolle_protocol::is_pid_alive;
use std::path::Path;
use std::process::{Command, Stdio};

pub fn read_active_runtime(base_dir: &Path) -> Option<RuntimeState> {
    let rt = load_runtime(base_dir)?;
    if is_pid_alive(rt.pid) {
        Some(rt)
    } else {
        remove_runtime(base_dir);
        None
    }
}

pub fn start_daemon_detached(base_dir: &Path) -> Result<(), String> {
    if let Some(rt) = read_active_runtime(base_dir) {
        return Err(format!("Daemon is already running with PID {}", rt.pid));
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.arg("run")
        .current_dir(base_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }

    cmd.spawn().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn stop_daemon(base_dir: &Path) -> Result<(), String> {
    let Some(rt) = read_active_runtime(base_dir) else {
        return Ok(());
    };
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
    remove_runtime(base_dir);
    Ok(())
}
