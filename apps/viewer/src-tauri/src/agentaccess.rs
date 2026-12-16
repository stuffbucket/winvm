use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::settings;

const SECTION: &str = "agents";
const MAX_REASON: usize = 300;

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "lowercase")]
enum Level {
    Off,
    Observe,
    Interact,
    Full,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Op {
    Read,
    Write,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Folder {
    path: String,
    ops: Vec<Op>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Layer {
    mcp: Option<Level>,
    cua: Option<Level>,
    #[serde(default)]
    folders: Vec<Folder>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Policy {
    #[serde(default)]
    winvm: Layer,
    #[serde(default)]
    instances: BTreeMap<String, Layer>,
}

#[derive(Clone, Copy)]
enum Iface {
    Mcp,
    Cua,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    Cancelled,
    Unconfirmed,
    Refused,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Refusal {
    kind: Why,
    message: String,
}

impl Refusal {
    fn new(kind: Why, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
}

impl From<String> for Refusal {
    fn from(message: String) -> Self {
        Self::new(Why::Refused, message)
    }
}

impl Layer {
    fn level(&self, iface: Iface) -> Option<Level> {
        match iface {
            Iface::Mcp => self.mcp,
            Iface::Cua => self.cua,
        }
    }
}

impl Policy {
    fn parse(v: &Value) -> Result<Self, String> {
        if v.is_null() {
            return Ok(Self::default());
        }
        Self::deserialize(v).map_err(|e| format!("not an agents section winvm reads: {e}"))
    }

    fn level(&self, iface: Iface, instance: Option<&str>) -> Level {
        instance
            .and_then(|n| self.instances.get(n))
            .and_then(|l| l.level(iface))
            .or(self.winvm.level(iface))
            .unwrap_or(Level::Off)
    }

    fn grants(&self) -> BTreeSet<(Option<&str>, &str, Op)> {
        let layers = std::iter::once((None, &self.winvm))
            .chain(self.instances.iter().map(|(n, l)| (Some(n.as_str()), l)));
        layers
            .flat_map(|(scope, l)| {
                l.folders
                    .iter()
                    .flat_map(move |f| f.ops.iter().map(move |op| (scope, f.path.as_str(), *op)))
            })
            .collect()
    }
}

fn widens(before: &Policy, after: &Policy) -> bool {
    let scopes: BTreeSet<Option<&str>> = std::iter::once(None)
        .chain(
            before
                .instances
                .keys()
                .chain(after.instances.keys())
                .map(|n| Some(n.as_str())),
        )
        .collect();
    let higher = [Iface::Mcp, Iface::Cua].iter().any(|&iface| {
        scopes
            .iter()
            .any(|&s| after.level(iface, s) > before.level(iface, s))
    });
    higher || !after.grants().is_subset(&before.grants())
}

fn check_reason(reason: &str) -> Result<(), Refusal> {
    if reason.trim().is_empty()
        || reason.chars().count() > MAX_REASON
        || reason.chars().any(char::is_control)
    {
        return Err(Refusal::new(
            Why::Refused,
            "the change to confirm isn't described",
        ));
    }
    Ok(())
}

fn apply(
    file: &Path,
    next: &Value,
    change: Option<&str>,
    confirm: impl FnOnce(&str) -> Result<(), Refusal>,
) -> Result<(), Refusal> {
    let after = Policy::parse(next)?;
    let before = settings::read_all(file)?
        .get(SECTION)
        .and_then(|v| Policy::parse(v).ok())
        .unwrap_or_default();
    match change {
        Some(reason) => {
            check_reason(reason)?;
            confirm(reason)?;
        }
        None if widens(&before, &after) => {
            return Err(Refusal::new(
                Why::Refused,
                "allowing agents more needs you to confirm it's you",
            ));
        }
        None => {}
    }
    Ok(settings::set_section(file, SECTION, next)?)
}

#[tauri::command]
pub async fn agents_apply(agents: Value, change: Option<String>) -> Result<(), Refusal> {
    tauri::async_runtime::spawn_blocking(move || {
        settings::update(|file| Ok(apply(file, &agents, change.as_deref(), presence::confirm)))?
    })
    .await
    .map_err(|e| Refusal::from(e.to_string()))?
}

#[cfg(target_os = "macos")]
mod presence {
    use super::{Refusal, Why};
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAError, LAPolicy};
    use std::sync::mpsc;

    pub fn confirm(reason: &str) -> Result<(), Refusal> {
        let (tx, rx) = mpsc::channel::<Result<(), Refusal>>();
        let reply = RcBlock::new(move |ok: Bool, error: *mut NSError| {
            let result = if ok.as_bool() {
                Ok(())
            } else {
                // SAFETY: LocalAuthentication passes a valid NSError, or null, that lives for this call.
                Err(match unsafe { error.as_ref() } {
                    Some(e)
                        if [
                            LAError::UserCancel,
                            LAError::SystemCancel,
                            LAError::AppCancel,
                        ]
                        .contains(&LAError(e.code())) =>
                    {
                        Refusal::new(Why::Cancelled, "you cancelled, so nothing changed")
                    }
                    Some(e) => Refusal::new(Why::Unconfirmed, e.localizedDescription().to_string()),
                    None => Refusal::new(Why::Unconfirmed, "macOS didn't confirm it's you"),
                })
            };
            let _ = tx.send(result);
        });
        // SAFETY: a fresh LAContext; the reply block is retained by LocalAuthentication until it runs once.
        unsafe {
            let context = LAContext::new();
            context.evaluatePolicy_localizedReason_reply(
                LAPolicy::DeviceOwnerAuthentication,
                &NSString::from_str(reason),
                &reply,
            );
        }
        rx.recv()
            .unwrap_or_else(|_| Err(Refusal::new(Why::Unconfirmed, "macOS didn't answer")))
    }
}

#[cfg(not(target_os = "macos"))]
mod presence {
    use super::{Refusal, Why};

    pub fn confirm(_reason: &str) -> Result<(), Refusal> {
        Err(Refusal::new(
            Why::Unconfirmed,
            "confirming it's you needs macOS",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::{apply, widens, Policy, Refusal, Why};
    use serde_json::{json, Value};
    use std::cell::Cell;
    use std::path::{Path, PathBuf};

    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("winvm-agentaccess-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self) -> PathBuf {
            self.0.join("settings.json")
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn policy(v: &Value) -> Policy {
        Policy::parse(v).unwrap()
    }

    #[test]
    fn widens_exactly_where_the_cli_says_it_does() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/core/tests/fixtures/agent-widening.json");
        let cases: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(file).expect("fixture")).unwrap();
        assert!(cases.len() > 5);
        for c in cases {
            let expected = !c["widens"].as_array().expect("widens").is_empty();
            assert_eq!(
                widens(&policy(&c["before"]), &policy(&c["after"])),
                expected,
                "{}",
                c["name"]
            );
        }
    }

    #[test]
    fn widening_writes_only_after_confirmation() {
        let dir = Dir::new("confirm");
        std::fs::write(dir.file(), "{\n  \"viewer.pauseOverlay\": false\n}\n").unwrap();
        let next = json!({ "winvm": { "mcp": "interact" } });
        let refused = apply(&dir.file(), &next, Some("allow it in winvm"), |_| {
            Err(Refusal::new(Why::Cancelled, "cancelled"))
        });
        assert_eq!(refused.unwrap_err().kind, Why::Cancelled);
        assert_eq!(
            std::fs::read_to_string(dir.file()).unwrap(),
            "{\n  \"viewer.pauseOverlay\": false\n}\n"
        );
        assert_eq!(
            apply(&dir.file(), &next, None, |_| Ok(()))
                .unwrap_err()
                .kind,
            Why::Refused
        );
        let asked = Cell::new(String::new());
        apply(&dir.file(), &next, Some("allow it in winvm"), |r| {
            asked.set(r.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(asked.take(), "allow it in winvm");
        assert_eq!(
            std::fs::read_to_string(dir.file()).unwrap(),
            "{\n  \"viewer.pauseOverlay\": false,\n  \"agents\": {\n    \"winvm\": {\n      \"mcp\": \"interact\"\n    }\n  }\n}\n"
        );
        assert!(!dir.0.read_dir().unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")));
    }

    #[test]
    fn a_refusal_reaches_the_app_as_its_kind_and_message() {
        assert_eq!(
            serde_json::to_value(Refusal::new(Why::Cancelled, "you cancelled")).unwrap(),
            json!({ "kind": "cancelled", "message": "you cancelled" })
        );
    }

    #[test]
    fn narrowing_never_asks_and_clearing_removes_the_section() {
        let dir = Dir::new("narrow");
        std::fs::write(
            dir.file(),
            r#"{"agents":{"winvm":{"mcp":"full"}},"other":1}"#,
        )
        .unwrap();
        let never = |_: &str| -> Result<(), Refusal> { panic!("narrowing asked") };
        apply(
            &dir.file(),
            &json!({ "winvm": { "mcp": "observe" } }),
            None,
            never,
        )
        .unwrap();
        apply(&dir.file(), &Value::Null, None, never).unwrap();
        let all: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.file()).unwrap()).unwrap();
        assert_eq!(all, json!({ "other": 1 }));
    }

    #[test]
    fn writes_keep_the_file_order_like_the_cli() {
        let dir = Dir::new("order");
        std::fs::write(
            dir.file(),
            r#"{"zeta":{"b":1,"a":[{"y":true,"x":null}]},"agents":{"winvm":{"mcp":"full"}},"alpha":{"d":"x","c":{"f":1,"e":{}}}}"#,
        )
        .unwrap();
        let read = || std::fs::read_to_string(dir.file()).unwrap();
        let ok = |_: &str| Ok(());
        apply(
            &dir.file(),
            &json!({ "winvm": { "mcp": "observe" } }),
            None,
            ok,
        )
        .unwrap();
        assert_eq!(
            read(),
            "{\n  \"zeta\": {\n    \"b\": 1,\n    \"a\": [\n      {\n        \"y\": true,\n        \"x\": null\n      }\n    ]\n  },\n  \"agents\": {\n    \"winvm\": {\n      \"mcp\": \"observe\"\n    }\n  },\n  \"alpha\": {\n    \"d\": \"x\",\n    \"c\": {\n      \"f\": 1,\n      \"e\": {}\n    }\n  }\n}\n"
        );
        apply(&dir.file(), &Value::Null, None, ok).unwrap();
        assert_eq!(
            read(),
            "{\n  \"zeta\": {\n    \"b\": 1,\n    \"a\": [\n      {\n        \"y\": true,\n        \"x\": null\n      }\n    ]\n  },\n  \"alpha\": {\n    \"d\": \"x\",\n    \"c\": {\n      \"f\": 1,\n      \"e\": {}\n    }\n  }\n}\n"
        );
        apply(
            &dir.file(),
            &json!({ "winvm": { "cua": "observe", "mcp": "full" } }),
            Some("allow it in winvm"),
            ok,
        )
        .unwrap();
        assert_eq!(
            read(),
            "{\n  \"zeta\": {\n    \"b\": 1,\n    \"a\": [\n      {\n        \"y\": true,\n        \"x\": null\n      }\n    ]\n  },\n  \"alpha\": {\n    \"d\": \"x\",\n    \"c\": {\n      \"f\": 1,\n      \"e\": {}\n    }\n  },\n  \"agents\": {\n    \"winvm\": {\n      \"cua\": \"observe\",\n      \"mcp\": \"full\"\n    }\n  }\n}\n"
        );
    }

    #[test]
    fn refuses_bad_input_and_files_it_cannot_keep() {
        let dir = Dir::new("bad");
        let ok = |_: &str| Ok(());
        assert!(apply(
            &dir.file(),
            &json!({ "winvm": { "mcp": "everything" } }),
            Some("winvm"),
            ok
        )
        .is_err());
        assert!(apply(&dir.file(), &json!({ "nope": {} }), Some("winvm"), ok).is_err());
        assert!(apply(
            &dir.file(),
            &json!({ "winvm": { "mcp": "full" } }),
            Some(" "),
            ok
        )
        .is_err());
        std::fs::write(dir.file(), "not json").unwrap();
        assert!(apply(&dir.file(), &Value::Null, None, ok).is_err());
        assert_eq!(std::fs::read_to_string(dir.file()).unwrap(), "not json");
    }

    #[test]
    fn a_malformed_stored_section_counts_as_everything_off() {
        let dir = Dir::new("malformed");
        std::fs::write(
            dir.file(),
            r#"{"agents":{"winvm":{"mcp":"full","bogus":1}}}"#,
        )
        .unwrap();
        assert!(apply(
            &dir.file(),
            &json!({ "winvm": { "mcp": "full" } }),
            None,
            |_| Ok(())
        )
        .is_err());
    }
}
