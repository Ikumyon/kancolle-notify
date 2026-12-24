use kancolle_protocol::*;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

fn round_trip<T: DeserializeOwned + Serialize>(input: &Value) -> serde_json::Result<Value> {
    let decoded: T = serde_json::from_str(&input.to_string())?;
    serde_json::to_value(decoded)
}

fn node() -> Command {
    let mut command = Command::new("node");
    command.args(["--experimental-strip-types", "../../packages/contract/tests/wire.mjs"]);
    command
}

fn verify_timer_changes(mut snapshot: Snapshot) {
    let original = snapshot.timers.clone();
    let mut fixed = original.iter().find(|t| t.kind == TimerKind::Expedition).unwrap().clone();
    let mut manual = original.iter().find(|t| t.kind == TimerKind::Manual).unwrap().clone();
    let next = snapshot.revision + 1;
    fixed.state = TimerState::Complete;
    snapshot.apply_timer_changes(next, vec![fixed.clone()]);
    assert_eq!(snapshot.timers.len(), original.len());
    for (before, after) in original.iter().zip(&snapshot.timers) {
        if before.id == fixed.id {
            assert_eq!(after.state, TimerState::Complete);
        } else {
            assert_eq!(json!(before), json!(after));
        }
    }
    for state in [TimerState::Cancelled, TimerState::Complete] {
        manual.state = state;
        snapshot.apply_timer_changes(snapshot.revision + 1, vec![manual.clone()]);
        assert!(!snapshot.timers.iter().any(|t| t.id == manual.id));
        manual.state = TimerState::Active;
        snapshot.apply_timer_changes(next, vec![manual.clone()]);
        assert_eq!(snapshot.timers.len(), original.len() - 1);
        snapshot.apply_timer_changes(snapshot.revision + 1, vec![manual.clone()]);
        assert_eq!(snapshot.timers.len(), original.len());
    }
}

#[test]
fn rust_and_typescript_agree() {
    let cases = node().arg("emit").stderr(Stdio::inherit()).output().unwrap();
    assert!(cases.status.success());
    let cases: Vec<Value> = serde_json::from_slice(&cases.stdout).unwrap();
    let snapshot = cases.iter().find(|c| c["name"] == "server/snapshot").unwrap();
    verify_timer_changes(serde_json::from_value(snapshot["data"].clone()).unwrap());
    let mut replies = Vec::new();
    for case in &cases {
        let data = &case["data"];
        let result = match case["schema"].as_str().unwrap() {
            "server" => round_trip::<ServerWsMessage>(data),
            "daemon" => round_trip::<DaemonWsMessage>(data),
            "timer" => round_trip::<CentralTimer>(data),
            "settings" => round_trip::<Settings>(data),
            "health" => round_trip::<HealthResponse>(data),
            "local" => round_trip::<LocalConfig>(data),
            "runtime" => round_trip::<RuntimeState>(data),
            "join" => round_trip::<DeviceJoinRequest>(data),
            "joined" => round_trip::<DeviceJoinResponse>(data),
            other => panic!("unknown schema: {other}"),
        };
        assert_eq!(result.is_ok(), case["valid"].as_bool().unwrap(), "{}: {result:?}", case["name"]);
        if let Ok(output) = result {
            replies.push(output);
        }
    }
    let payload = json!({
        "replies": replies,
        "header": PROTOCOL_HEADER,
        "versions": {"cloud_http": CLOUD_HTTP_VERSION, "cloud_ws": CLOUD_WS_VERSION, "local_api": LOCAL_API_VERSION},
        "pong": DaemonWsMessage::Pong { now: 123 },
        "local": LocalConfig::default(),
    });
    let mut verifier = node().arg("verify").stdin(Stdio::piped()).spawn().unwrap();
    verifier.stdin.take().unwrap().write_all(payload.to_string().as_bytes()).unwrap();
    assert!(verifier.wait().unwrap().success());
}
