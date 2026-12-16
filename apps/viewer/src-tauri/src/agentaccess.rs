use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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

pub(crate) fn config_dir(var: impl Fn(&str) -> Option<String>) -> Result<PathBuf, String> {
    if let Some(xdg) = var("XDG_CONFIG_HOME").filter(|v| Path::new(v).is_absolute()) {
        return Ok(PathBuf::from(xdg).join("winvm"));
    }
    let home = var("HOME")
        .filter(|v| !v.is_empty())
        .ok_or("HOME isn't set")?;
    Ok(PathBuf::from(home).join(".config").join("winvm"))
}

pub(crate) fn read_all(file: &Path) -> Result<Map<String, Value>, String> {
    let text = match std::fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(format!("can't read {}: {e}", file.display())),
    };
    match serde_json::from_str(&text) {
        Ok(Value::Object(all)) => Ok(all),
        _ => Err(format!(
            "{} isn't a JSON object, so winvm won't write over it",
            file.display()
        )),
    }
}

fn write_all(file: &Path, all: &Map<String, Value>) -> Result<(), String> {
    let dir = file.parent().ok_or("the settings file has no folder")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    let mut text = serde_json::to_string_pretty(all).map_err(|e| e.to_string())?;
    text.push('\n');
    let tmp = PathBuf::from(format!("{}.{}.tmp", file.display(), std::process::id()));
    std::fs::write(&tmp, text).map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("can't replace {}: {e}", file.display())
    })
}

fn check_reason(reason: &str) -> Result<(), String> {
    if reason.trim().is_empty()
        || reason.chars().count() > MAX_REASON
        || reason.chars().any(char::is_control)
    {
        return Err("the change to confirm isn't described".into());
    }
    Ok(())
}

fn apply(
    file: &Path,
    next: &Value,
    change: Option<&str>,
    confirm: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    let after = Policy::parse(next)?;
    let stored = read_all(file)?;
    let before = stored
        .get(SECTION)
        .and_then(|v| Policy::parse(v).ok())
        .unwrap_or_default();
    match change {
        Some(reason) => {
            check_reason(reason)?;
            confirm(reason)?;
        }
        None if widens(&before, &after) => {
            return Err("allowing agents more needs you to confirm it's you".into());
        }
        None => {}
    }
    let mut all = read_all(file)?;
    if next.is_null() {
        all.shift_remove(SECTION);
    } else {
        all.insert(SECTION.into(), next.clone());
    }
    write_all(file, &all)
}

static WRITING: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn agents_apply(agents: Value, change: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _held = WRITING.lock().map_err(|e| e.to_string())?;
        let file = config_dir(|k| std::env::var(k).ok())?.join("settings.json");
        apply(&file, &agents, change.as_deref(), presence::confirm)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
mod presence {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAError, LAPolicy};
    use std::sync::mpsc;

    pub fn confirm(reason: &str) -> Result<(), String> {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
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
                        "you cancelled, so nothing changed".to_owned()
                    }
                    Some(e) => format!("{}; nothing changed", e.localizedDescription()),
                    None => "macOS didn't confirm it's you; nothing changed".to_owned(),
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
            .unwrap_or_else(|_| Err("macOS didn't answer; nothing changed".to_owned()))
    }
}

#[cfg(not(target_os = "macos"))]
mod presence {
    pub fn confirm(_reason: &str) -> Result<(), String> {
        Err("confirming it's you needs macOS".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{apply, config_dir, widens, Policy};
    use serde_json::{json, Value};
    use std::cell::Cell;
    use std::path::PathBuf;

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

    fn wider(before: &Value, after: &Value) -> bool {
        widens(&policy(before), &policy(after))
    }

    #[test]
    fn higher_levels_new_folders_and_write_are_wider() {
        assert!(wider(
            &Value::Null,
            &json!({ "winvm": { "mcp": "observe" } })
        ));
        assert!(wider(
            &json!({ "winvm": { "mcp": "full" }, "instances": { "a": { "mcp": "observe" } } }),
            &json!({ "winvm": { "mcp": "full" } })
        ));
        assert!(wider(
            &Value::Null,
            &json!({ "instances": { "a": { "cua": "interact" } } })
        ));
        assert!(wider(
            &json!({ "winvm": { "folders": [{ "path": "~/Downloads", "ops": ["read"] }] } }),
            &json!({ "winvm": { "folders": [{ "path": "~/Downloads", "ops": ["read", "write"] }] } })
        ));
        assert!(wider(
            &Value::Null,
            &json!({ "winvm": { "folders": [{ "path": "~/Work", "ops": [] }, { "path": "~/Pics", "ops": ["read"] }] } })
        ));
    }

    #[test]
    fn lower_or_equal_levels_and_removed_access_are_not_wider() {
        assert!(!wider(
            &json!({ "winvm": { "mcp": "full", "cua": "observe" } }),
            &json!({ "winvm": { "mcp": "observe" } })
        ));
        assert!(!wider(
            &json!({ "winvm": { "mcp": "interact" } }),
            &json!({ "winvm": { "mcp": "interact" }, "instances": { "a": { "mcp": "interact" } } })
        ));
        assert!(!wider(
            &json!({ "winvm": { "folders": [{ "path": "~/Downloads", "ops": ["read", "write"] }] } }),
            &json!({ "winvm": { "folders": [{ "path": "~/Downloads", "ops": ["read"] }] } })
        ));
        assert!(!wider(&json!({ "winvm": { "mcp": "full" } }), &Value::Null));
    }

    #[test]
    fn widening_writes_only_after_confirmation() {
        let dir = Dir::new("confirm");
        std::fs::write(dir.file(), "{\n  \"viewer.pauseOverlay\": false\n}\n").unwrap();
        let next = json!({ "winvm": { "mcp": "interact" } });
        let refused = apply(&dir.file(), &next, Some("allow it in winvm"), |_| {
            Err("cancelled".into())
        });
        assert_eq!(refused, Err("cancelled".into()));
        assert_eq!(
            std::fs::read_to_string(dir.file()).unwrap(),
            "{\n  \"viewer.pauseOverlay\": false\n}\n"
        );
        assert!(apply(&dir.file(), &next, None, |_| Ok(())).is_err());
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
    fn narrowing_never_asks_and_clearing_removes_the_section() {
        let dir = Dir::new("narrow");
        std::fs::write(
            dir.file(),
            r#"{"agents":{"winvm":{"mcp":"full"}},"other":1}"#,
        )
        .unwrap();
        let never = |_: &str| -> Result<(), String> { panic!("narrowing asked") };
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

    #[test]
    fn finds_the_settings_folder_like_the_cli() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |k: &str| {
                pairs
                    .iter()
                    .find(|(n, _)| *n == k)
                    .map(|(_, v)| (*v).to_owned())
            }
        };
        assert_eq!(
            config_dir(env(&[("HOME", "/Users/t")])).unwrap(),
            PathBuf::from("/Users/t/.config/winvm")
        );
        assert_eq!(
            config_dir(env(&[("HOME", "/Users/t"), ("XDG_CONFIG_HOME", "/x/conf")])).unwrap(),
            PathBuf::from("/x/conf/winvm")
        );
        assert_eq!(
            config_dir(env(&[("HOME", "/Users/t"), ("XDG_CONFIG_HOME", "rel")])).unwrap(),
            PathBuf::from("/Users/t/.config/winvm")
        );
    }
}
