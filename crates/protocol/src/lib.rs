use serde::{de::Error, Deserialize, Deserializer, Serialize};
use std::collections::BTreeMap;
use std::num::{NonZeroU16, NonZeroU32};
#[cfg(target_os = "linux")]
use std::path::Path;

mod snapshot;
pub use snapshot::*;
mod ws;
pub use ws::{DaemonWsMessage, ServerWsMessage};
mod join;
pub use join::{DeviceJoinRequest, DeviceJoinResponse};

pub const CLOUD_HTTP_VERSION: u32 = 2;
pub const CLOUD_WS_VERSION: u32 = 2;
pub const LOCAL_API_VERSION: u32 = 1;

pub const PROTOCOL_HEADER: &str = "X-Kancolle-Protocol";

/// 拡張の接続許可範囲と揃え、設定ファイルからの読み込み時も送信前に確認する。
pub fn validate_server_url(value: &str) -> Result<(), &'static str> {
    let valid = url::Url::parse(value).is_ok_and(|url| {
        let host = url.host_str().unwrap_or_default();
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && ((url.scheme() == "https" && host.ends_with(".workers.dev"))
                || (url.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1")))
    });
    valid.then_some(()).ok_or("通知サーバーは https://*.workers.dev またはローカル開発環境を指定してください。")
}

/// 双方の対応プロトコルバージョンのうち、共通する最大の整数バージョンを返す。
pub fn negotiate_protocol_version(supported_a: &[u32], supported_b: &[u32]) -> Option<u32> {
    supported_a
        .iter()
        .copied()
        .filter(|ver| *ver != 0 && supported_b.contains(ver))
        .max()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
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

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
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
    #[serde(deserialize_with = "positive_pid")]
    pub pid: u32,
    #[serde(deserialize_with = "positive_port")]
    pub port: u16,
    #[serde(deserialize_with = "nonempty_string")]
    pub token: String,
    #[serde(deserialize_with = "runtime_mode")]
    pub mode: String,
}

fn positive_pid<'de, D: Deserializer<'de>>(de: D) -> Result<u32, D::Error> {
    NonZeroU32::deserialize(de).map(NonZeroU32::get)
}

fn positive_port<'de, D: Deserializer<'de>>(de: D) -> Result<u16, D::Error> {
    NonZeroU16::deserialize(de).map(NonZeroU16::get)
}

fn nonempty_string<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    let value = String::deserialize(de)?;
    if value.is_empty() {
        return Err(D::Error::custom("空の文字列は指定できません"));
    }
    Ok(value)
}

fn runtime_mode<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    let value = String::deserialize(de)?;
    match value.as_str() {
        "daemon" | "temporary" => Ok(value),
        _ => Err(D::Error::custom(
            "起動モードは daemon または temporary です",
        )),
    }
}

fn protocol_versions<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<u32>, D::Error> {
    let versions = Vec::<u32>::deserialize(de)?;
    if versions.contains(&0) {
        return Err(D::Error::custom("プロトコルバージョンは正の整数です"));
    }
    Ok(versions)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthProtocols {
    #[serde(deserialize_with = "protocol_versions")]
    pub cloud_http: Vec<u32>,
    #[serde(deserialize_with = "protocol_versions")]
    pub cloud_ws: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    #[serde(deserialize_with = "nonempty_string")]
    pub server_version: String,
    #[serde(deserialize_with = "nonempty_string")]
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
