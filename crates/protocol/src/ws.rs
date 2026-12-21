use crate::{CentralTimer, DiagnosticsState, Settings, Snapshot, TimerKind};
use serde::{Deserialize, Deserializer, Serialize};

fn bounded<'de, D: Deserializer<'de>, const LIMIT: usize>(d: D) -> Result<String, D::Error> {
    let text = String::deserialize(d)?;
    if text.encode_utf16().count() > LIMIT {
        return Err(serde::de::Error::custom("notification text too long"));
    }
    Ok(text)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerWsMessage {
    Snapshot(Snapshot),
    Notification {
        kind: TimerKind,
        #[serde(deserialize_with = "bounded::<_, 200>")]
        title: String,
        #[serde(deserialize_with = "bounded::<_, 500>")]
        body: String,
        #[serde(rename = "soundKind")]
        sound_kind: TimerKind,
        #[serde(rename = "occurredAt")]
        occurred_at: u64,
    },
    TimersUpdated {
        revision: u64,
        timers: Vec<CentralTimer>,
    },
    SettingsUpdated {
        settings: Settings,
    },
    DiagnosticsUpdated {
        diagnostics: DiagnosticsState,
    },
    Ping {
        now: u64,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DaemonWsMessage {
    Pong { now: u64 },
    SyncRequest,
}
