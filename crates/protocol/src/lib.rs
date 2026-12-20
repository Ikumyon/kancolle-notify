use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(target_os = "linux")]
use std::path::Path;

pub const CLOUD_HTTP_VERSION: u32 = 1;
pub const CLOUD_WS_VERSION: u32 = 1;
pub const LOCAL_API_VERSION: u32 = 1;

pub const PROTOCOL_HEADER: &str = "X-Kancolle-Protocol";

/// 双方の対応プロトコルバージョンのうち、共通する最大の整数バージョンを返す。
pub fn negotiate_protocol_version(supported_a: &[u32], supported_b: &[u32]) -> Option<u32> {
    supported_a
        .iter()
        .copied()
        .filter(|ver| supported_b.contains(ver))
        .max()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalNotifyConfig {
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub sounds: BTreeMap<String, String>,
    #[serde(default)]
    pub icons: BTreeMap<String, String>,
    #[serde(default)]
    pub app_window_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalConfig {
    #[serde(default)]
    pub server_url: String,
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub device_token: String,
    #[serde(default)]
    pub local_notify: LocalNotifyConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeState {
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthProtocols {
    pub cloud_http: Vec<u32>,
    pub cloud_ws: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub server_version: String,
    pub server_hash: String,
    pub protocols: HealthProtocols,
}

#[cfg(windows)]
pub fn is_pid_alive(pid: u32) -> bool {
    const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_TIMEOUT: u32 = 0x0000_0102;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> isize;
        fn WaitForSingleObject(hHandle: isize, dwMilliseconds: u32) -> u32;
        fn CloseHandle(hObject: isize) -> i32;
    }

    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle == 0 {
            return false;
        }
        let wait = WaitForSingleObject(handle, 0);
        CloseHandle(handle);
        wait == WAIT_TIMEOUT
    }
}

#[cfg(target_os = "linux")]
pub fn is_pid_alive(pid: u32) -> bool {
    Path::new(&format!("/proc/{pid}")).exists()
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn is_pid_alive(_pid: u32) -> bool {
    false
}
