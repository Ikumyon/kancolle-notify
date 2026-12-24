use serde::{de::Error, Deserialize, Deserializer, Serialize};

// deserialize_with を指定すると、Option でもフィールドの省略と明示的な null を区別できる。
fn required_nullable<'de, D: Deserializer<'de>>(de: D) -> Result<Option<u64>, D::Error> {
    Option::deserialize(de)
}

fn optional_integer<'de, D: Deserializer<'de>>(de: D) -> Result<Option<u64>, D::Error> {
    u64::deserialize(de).map(Some)
}

fn offset_seconds<'de, D: Deserializer<'de>>(de: D) -> Result<i32, D::Error> {
    let value = i32::deserialize(de)?;
    if !(-3600..=3600).contains(&value) {
        return Err(D::Error::custom("offsetSec must be in -3600..=3600"));
    }
    Ok(value)
}

const MAX_FATIGUE: u8 = 54;

fn fatigue_target<'de, D: Deserializer<'de>>(de: D) -> Result<u8, D::Error> {
    let value = u8::deserialize(de)?;
    if value > MAX_FATIGUE {
        return Err(D::Error::custom("fatigueTarget must be in 0..=54"));
    }
    Ok(value)
}

fn optional_target<'de, D: Deserializer<'de>>(de: D) -> Result<Option<u8>, D::Error> {
    fatigue_target(de).map(Some)
}

fn fleet_target<'de, D: Deserializer<'de>>(de: D) -> Result<Option<u8>, D::Error> {
    let value = Option::<u8>::deserialize(de)?;
    if value.is_some_and(|v| v > MAX_FATIGUE) {
        return Err(D::Error::custom("fleet target must be null or in 0..=54"));
    }
    Ok(value)
}

fn fatigue_presets<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<u8>, D::Error> {
    let values = Vec::<u8>::deserialize(de)?;
    if !(1..=12).contains(&values.len()) || values.iter().any(|&v| v > MAX_FATIGUE) {
        return Err(D::Error::custom(
            "expected 1..=12 fatigue presets in 0..=54",
        ));
    }
    Ok(values)
}

/// WebSocket の初回同期とローカル API で共有する状態。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub revision: u64,
    pub now: u64,
    pub settings: Settings,
    pub timers: Vec<CentralTimer>,
    pub diagnostics: DiagnosticsState,
}

impl Snapshot {
    pub fn apply_timer_changes(&mut self, revision: u64, changes: Vec<CentralTimer>) {
        if revision < self.revision {
            return;
        }
        self.revision = revision;
        for timer in changes {
            let index = self.timers.iter().position(|old| old.id == timer.id);
            if timer.kind == TimerKind::Manual
                && matches!(timer.state, TimerState::Cancelled | TimerState::Complete)
            {
                if let Some(index) = index {
                    self.timers.remove(index);
                }
            } else if let Some(index) = index {
                self.timers[index] = timer;
            } else {
                self.timers.push(timer);
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(deserialize_with = "offset_seconds")]
    pub offset_sec: i32,
    pub hide_build_name: bool,
    pub providers: Providers,
    pub categories: Categories,
    pub calculation: Calculation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Providers {
    pub discord: bool,
    pub telegram: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Categories {
    pub expedition: bool,
    pub repair: bool,
    pub build: bool,
    pub akashi: bool,
    pub fatigue: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calculation {
    #[serde(deserialize_with = "fatigue_target")]
    pub fatigue_target: u8,
    #[serde(
        default,
        deserialize_with = "optional_target",
        skip_serializing_if = "Option::is_none"
    )]
    pub nosaki_target: Option<u8>,
    #[serde(deserialize_with = "fatigue_presets")]
    pub fatigue_presets: Vec<u8>,
    pub fatigue_targets: FatigueTargets,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FatigueTargets {
    #[serde(rename = "1", deserialize_with = "fleet_target")]
    pub fleet_1: Option<u8>,
    #[serde(rename = "2", deserialize_with = "fleet_target")]
    pub fleet_2: Option<u8>,
    #[serde(rename = "3", deserialize_with = "fleet_target")]
    pub fleet_3: Option<u8>,
    #[serde(rename = "4", deserialize_with = "fleet_target")]
    pub fleet_4: Option<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", try_from = "String")]
pub enum TimerKind {
    Expedition,
    Repair,
    Build,
    Akashi,
    Fatigue,
    Manual,
}

impl TryFrom<String> for TimerKind {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        [
            Self::Expedition,
            Self::Repair,
            Self::Build,
            Self::Akashi,
            Self::Fatigue,
            Self::Manual,
        ]
        .into_iter()
        .find(|kind| kind.as_str() == value)
        .ok_or("invalid timer kind")
    }
}

impl TimerKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Expedition => "expedition",
            Self::Repair => "repair",
            Self::Build => "build",
            Self::Akashi => "akashi",
            Self::Fatigue => "fatigue",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", try_from = "String")]
pub enum TimerState {
    Active,
    Pending,
    Complete,
    Empty,
    Cancelled,
}

impl TryFrom<String> for TimerState {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        match value.as_str() {
            "active" => Ok(Self::Active),
            "pending" => Ok(Self::Pending),
            "complete" => Ok(Self::Complete),
            "empty" => Ok(Self::Empty),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err("invalid timer state"),
        }
    }
}

fn event_id<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    let id = String::deserialize(de)?;
    if !(1..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(D::Error::custom("invalid timer event id"));
    }
    Ok(id)
}

// Valibot の文字列長は JavaScript と同じ UTF-16 コード単位で数える。
fn event_phase<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    let phase = String::deserialize(de)?;
    if !(1..=64).contains(&phase.encode_utf16().count()) {
        return Err(D::Error::custom("invalid timer event phase length"));
    }
    Ok(phase)
}

fn event_text<'de, D: Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    let text = String::deserialize(de)?;
    if text.encode_utf16().count() > 200 {
        return Err(D::Error::custom("timer event text too long"));
    }
    Ok(Some(text))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerEvent {
    #[serde(deserialize_with = "event_id")]
    pub id: String,
    #[serde(deserialize_with = "event_phase")]
    pub phase: String,
    #[serde(deserialize_with = "required_nullable")]
    pub end_at: Option<u64>,
    #[serde(
        default,
        deserialize_with = "event_text",
        skip_serializing_if = "Option::is_none"
    )]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CentralTimer {
    pub id: String,
    pub kind: TimerKind,
    pub slot: Option<u8>,
    pub name: String,
    pub state: TimerState,
    pub start_at: Option<u64>,
    pub end_at: Option<u64>,
    pub events: Vec<TimerEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    pub observed_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
    pub notify_at: Option<u64>,
}

impl<'de> Deserialize<'de> for CentralTimer {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(remote = "CentralTimer", rename_all = "camelCase")]
        struct TimerFields {
            id: String,
            kind: TimerKind,
            #[serde(deserialize_with = "Option::deserialize")]
            slot: Option<u8>,
            name: String,
            state: TimerState,
            #[serde(deserialize_with = "required_nullable")]
            start_at: Option<u64>,
            #[serde(deserialize_with = "required_nullable")]
            end_at: Option<u64>,
            events: Vec<TimerEvent>,
            #[serde(default, deserialize_with = "optional_integer")]
            revision: Option<u64>,
            observed_at: Option<u64>,
            #[serde(default, deserialize_with = "optional_integer")]
            updated_at: Option<u64>,
            notify_at: Option<u64>,
        }

        let timer = TimerFields::deserialize(de)?;
        if !(1..=128).contains(&timer.id.encode_utf16().count())
            || timer.name.encode_utf16().count() > 200
        {
            return Err(D::Error::custom("invalid timer id or name length"));
        }
        let valid_slot = match timer.kind {
            TimerKind::Manual => timer.slot.is_none(),
            _ => matches!(timer.slot, Some(1..=4)),
        };
        if !valid_slot {
            return Err(D::Error::custom("invalid slot for timer kind"));
        }
        if !(1..=10).contains(&timer.events.len()) {
            return Err(D::Error::custom("expected 1..=10 timer events"));
        }
        if timer.state == TimerState::Active {
            let latest = timer.events.iter().filter_map(|event| event.end_at).max();
            if latest.is_none() || timer.end_at != latest {
                return Err(D::Error::custom(
                    "active timer endAt must match latest event",
                ));
            }
        }
        Ok(timer)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsState {
    pub enabled: bool,
    #[serde(deserialize_with = "required_nullable")]
    pub expires_at: Option<u64>,
}
