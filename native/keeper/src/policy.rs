use std::fs;
use std::io;
use std::path::Path;

use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Base {
    Home,
    Volumes,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layer {
    BuiltIn,
    Winvm,
    Instance,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub path: String,
    pub place: (Base, Vec<String>),
    pub read: bool,
    pub write: bool,
    pub layer: Layer,
}

pub struct Resolved<'a> {
    pub rule: &'a Rule,
    pub base: Base,
    pub root: &'a [String],
    pub rest: Vec<String>,
}

const LEVELS: [&str; 4] = ["off", "observe", "interact", "full"];
const SYSTEM: [&str; 14] = [
    "system",
    "library",
    "usr",
    "bin",
    "sbin",
    "etc",
    "private",
    "var",
    "tmp",
    "dev",
    "opt",
    "cores",
    "applications",
    "network",
];
const ICLOUD: [&str; 3] = ["library", "mobile documents", "com~apple~clouddocs"];
const PROTECTED: [&str; 3] = ["desktop", "documents", "downloads"];

pub fn fold(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

fn starts_with(path: &[String], prefix: &[String]) -> bool {
    prefix.len() <= path.len() && prefix.iter().zip(path).all(|(a, b)| fold(a) == fold(b))
}

fn folded_start(path: &[String], prefix: &[&str]) -> bool {
    prefix.len() <= path.len() && prefix.iter().zip(path).all(|(a, b)| *a == fold(b))
}

pub fn valid_instance(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && name.len() <= 64
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub fn library_refused(base: Base, parts: &[String]) -> bool {
    base == Base::Home && folded_start(parts, &["library"]) && !folded_start(parts, &ICLOUD)
}

fn protected(base: Base, parts: &[String]) -> bool {
    base == Base::Volumes
        || folded_start(parts, &ICLOUD)
        || parts
            .first()
            .is_some_and(|p| PROTECTED.contains(&fold(p).as_str()))
}

pub fn transfer(instance: &str) -> Rule {
    Rule {
        path: format!("~/winvm-transfer/{instance}"),
        place: (
            Base::Home,
            vec!["winvm-transfer".to_owned(), instance.to_owned()],
        ),
        read: true,
        write: true,
        layer: Layer::BuiltIn,
    }
}

fn absolute(path: &str, home: &[String]) -> Option<Vec<String>> {
    let tilde = path == "~" || path.starts_with("~/");
    if path.contains('\0') || !(tilde || path.starts_with('/')) {
        return None;
    }
    let body = &path[if tilde { 2.min(path.len()) } else { 1 }..];
    let rest: Vec<String> = if body.is_empty() {
        Vec::new()
    } else {
        body.split('/').map(str::to_owned).collect()
    };
    if rest.iter().any(|c| c.is_empty() || c == "." || c == "..") {
        return None;
    }
    Some(if tilde {
        home.iter().cloned().chain(rest).collect()
    } else {
        rest
    })
}

fn place(abs: &[String], home: &[String]) -> Option<(Base, Vec<String>)> {
    if starts_with(abs, home) {
        Some((Base::Home, abs[home.len()..].to_vec()))
    } else if abs.first().is_some_and(|c| fold(c) == "volumes") {
        Some((Base::Volumes, abs[1..].to_vec()))
    } else {
        None
    }
}

fn folder(v: &Value, at: &str, instance: bool, home: &[String]) -> Result<Rule, String> {
    let Some(map) = v.as_object() else {
        return Err(format!("{at} is not an object"));
    };
    if let Some(extra) = map.keys().find(|k| *k != "path" && *k != "ops") {
        return Err(format!("{at} has an unknown key {extra:?}"));
    }
    let (Some(path), Some(ops)) = (
        map.get("path").and_then(Value::as_str),
        map.get("ops").and_then(Value::as_array),
    ) else {
        return Err(format!("{at} needs a path and ops"));
    };
    let mut read = false;
    let mut write = false;
    for op in ops {
        let slot = match op.as_str() {
            Some("read") => &mut read,
            Some("write") => &mut write,
            _ => return Err(format!("{at}.ops has {op}")),
        };
        if *slot {
            return Err(format!("{at}.ops repeats {op}"));
        }
        *slot = true;
    }
    let Some(abs) = absolute(path, home) else {
        return Err(format!("{at}.path {path:?} is not a plain path"));
    };
    if abs.iter().any(|c| c.starts_with('.')) {
        return Err(format!("{at}.path {path:?} has a hidden part"));
    }
    let Some((base, parts)) = place(&abs, home) else {
        return Err(
            if abs
                .first()
                .is_some_and(|c| SYSTEM.contains(&fold(c).as_str()))
            {
                format!("{at}.path {path:?} is always off-limits")
            } else {
                format!("{at}.path {path:?} is outside your home folder and /Volumes")
            },
        );
    };
    if library_refused(base, &parts) {
        return Err(format!("{at}.path {path:?} is always off-limits"));
    }
    if instance && protected(base, &parts) {
        return Err(format!("{at}.path {path:?} is protected by macOS"));
    }
    Ok(Rule {
        path: path.to_owned(),
        place: (base, parts),
        read,
        write,
        layer: if instance {
            Layer::Instance
        } else {
            Layer::Winvm
        },
    })
}

fn layer(
    v: Option<&Value>,
    at: &str,
    instance: bool,
    home: &[String],
) -> Result<Vec<Rule>, String> {
    let empty = Map::new();
    let map = match v {
        Some(Value::Object(map)) => map,
        None | Some(Value::Null) if !instance => &empty,
        _ => return Err(format!("{at} is not an object")),
    };
    if let Some(extra) = map
        .keys()
        .find(|k| !matches!(k.as_str(), "mcp" | "cua" | "folders"))
    {
        return Err(format!("{at} has an unknown key {extra:?}"));
    }
    for key in ["mcp", "cua"] {
        if let Some(level) = map.get(key) {
            if !level.as_str().is_some_and(|l| LEVELS.contains(&l)) {
                return Err(format!("{at}.{key} is not a level"));
            }
        }
    }
    let folders = match map.get("folders") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(folders)) => folders,
        Some(_) => return Err(format!("{at}.folders is not a list")),
    };
    folders
        .iter()
        .enumerate()
        .map(|(i, f)| folder(f, &format!("{at}.folders[{i}]"), instance, home))
        .collect()
}

pub fn parse(agents: Option<&Value>, home: &[String], instance: &str) -> Result<Vec<Rule>, String> {
    let empty = Map::new();
    let map = match agents {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(map)) => map,
        Some(_) => return Err("agents is not an object".to_owned()),
    };
    if let Some(extra) = map.keys().find(|k| *k != "winvm" && *k != "instances") {
        return Err(format!("agents has an unknown key {extra:?}"));
    }
    let mut rules = vec![transfer(instance)];
    rules.extend(layer(map.get("winvm"), "agents.winvm", false, home)?);
    let instances = match map.get("instances") {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(map)) => map,
        Some(_) => return Err("agents.instances is not an object".to_owned()),
    };
    for (name, v) in instances {
        if !valid_instance(name) {
            return Err(format!("agents.instances has {name:?}"));
        }
        let own = layer(Some(v), &format!("agents.instances.{name}"), true, home)?;
        if name == instance {
            rules.extend(own);
        }
    }
    Ok(rules)
}

pub fn load(settings: &Path, home: &[String], instance: &str) -> Result<Vec<Rule>, String> {
    let text = match fs::read_to_string(settings) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![transfer(instance)]),
        Err(e) => return Err(format!("{}: {e}", settings.display())),
    };
    let all: Value = serde_json::from_str(&text)
        .map_err(|_| format!("{} is not valid JSON", settings.display()))?;
    let Some(all) = all.as_object() else {
        return Err(format!("{} is not a JSON object", settings.display()));
    };
    parse(all.get("agents"), home, instance).map_err(|e| format!("{}: {e}", settings.display()))
}

pub fn resolve<'a>(
    rules: &'a [Rule],
    root: &str,
    parts: &[String],
    access: Access,
) -> Result<Resolved<'a>, String> {
    let named = if root == "transfer" {
        rules.iter().find(|r| r.layer == Layer::BuiltIn)
    } else {
        rules.iter().rev().find(|r| r.path == root)
    };
    let Some(named) = named else {
        return Err(format!("no folder rule is named {root:?}"));
    };
    let (base, root_parts) = &named.place;
    let logical: Vec<String> = root_parts.iter().chain(parts).cloned().collect();
    decide(rules, *base, &logical, access)
}

pub fn decide<'a>(
    rules: &'a [Rule],
    base: Base,
    logical: &[String],
    access: Access,
) -> Result<Resolved<'a>, String> {
    if logical.iter().any(|p| p.starts_with('.')) {
        return Err("hidden files and folders are always off-limits".to_owned());
    }
    if library_refused(base, logical) {
        return Err("your Library folder is always off-limits".to_owned());
    }
    let skip_instance = protected(base, logical);
    let mut best: Option<(&Rule, &[String])> = None;
    for rule in rules {
        let (b, p) = &rule.place;
        if *b == base
            && !(skip_instance && rule.layer == Layer::Instance)
            && starts_with(logical, p)
            && best.is_none_or(|(_, longest)| p.len() >= longest.len())
        {
            best = Some((rule, p));
        }
    }
    let Some((rule, rule_root)) = best else {
        return Err("no folder rule covers that path".to_owned());
    };
    let allowed = match access {
        Access::Read => rule.read,
        Access::Write => rule.write,
    };
    if !allowed {
        let verb = if access == Access::Read {
            "read"
        } else {
            "write"
        };
        return Err(format!("agents may not {verb} {}", rule.path));
    }
    Ok(Resolved {
        rule,
        base,
        root: rule_root,
        rest: logical[rule_root.len()..].to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn home() -> Vec<String> {
        vec!["Users".to_owned(), "me".to_owned()]
    }

    fn rules(agents: &Value) -> Result<Vec<Rule>, String> {
        parse(Some(agents), &home(), "vm1")
    }

    fn parts(path: &str) -> Vec<String> {
        path.split('/').map(str::to_owned).collect()
    }

    #[test]
    fn nothing_configured_allows_only_the_transfer_folder() {
        let all = parse(None, &home(), "vm1").expect("empty policy");
        assert_eq!(all, vec![transfer("vm1")]);
        let got = resolve(&all, "transfer", &parts("a/b"), Access::Write).expect("transfer");
        assert_eq!(got.root, ["winvm-transfer", "vm1"]);
        assert_eq!(got.rest, ["a", "b"]);
        let by_path = resolve(&all, "~/winvm-transfer/vm1", &[], Access::Read).expect("by path");
        assert_eq!(by_path.rule.layer, Layer::BuiltIn);
    }

    #[test]
    fn malformed_policies_are_refused_whole() {
        for bad in [
            json!([]),
            json!({ "extra": 1 }),
            json!({ "winvm": { "mcp": "everything" } }),
            json!({ "winvm": { "folders": {} } }),
            json!({ "winvm": { "folders": [{ "path": "~/x", "ops": ["read", "read"] }] } }),
            json!({ "winvm": { "folders": [{ "path": "~/x", "ops": ["delete"] }] } }),
            json!({ "winvm": { "folders": [{ "path": "~/x", "ops": [], "why": 1 }] } }),
            json!({ "winvm": { "folders": [{ "path": "x", "ops": [] }] } }),
            json!({ "winvm": { "folders": [{ "path": "~/a/../b", "ops": [] }] } }),
            json!({ "winvm": { "folders": [{ "path": "~/.ssh", "ops": ["read"] }] } }),
            json!({ "winvm": { "folders": [{ "path": "~/Library/Keychains", "ops": ["read"] }] } }),
            json!({ "winvm": { "folders": [{ "path": "/etc", "ops": ["read"] }] } }),
            json!({ "instances": { "vm2": { "folders": [{ "path": "~/Documents", "ops": ["read"] }] } } }),
            json!({ "instances": { "../x": {} } }),
        ] {
            assert!(rules(&bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn winvm_wide_protected_folders_and_icloud_are_allowed() {
        let all = rules(&json!({ "winvm": { "folders": [
            { "path": "~/Documents", "ops": ["read"] },
            { "path": "~/Library/Mobile Documents/com~apple~CloudDocs", "ops": ["read", "write"] },
        ] } }))
        .expect("valid");
        assert!(resolve(&all, "~/Documents", &parts("x.txt"), Access::Read).is_ok());
        assert!(resolve(&all, "~/Documents", &parts("x.txt"), Access::Write).is_err());
        let icloud = "~/Library/Mobile Documents/com~apple~CloudDocs";
        assert!(resolve(&all, icloud, &parts("x"), Access::Write).is_ok());
    }

    #[test]
    fn the_longest_rule_decides_and_the_instance_layer_wins_ties() {
        let all = rules(&json!({
            "winvm": { "folders": [
                { "path": "~/Projects", "ops": ["read", "write"] },
                { "path": "~/Projects/keep", "ops": ["read"] },
            ] },
            "instances": { "vm1": { "folders": [{ "path": "~/Projects", "ops": ["read"] }] } },
        }))
        .expect("valid");
        assert!(resolve(&all, "~/Projects", &parts("keep/x"), Access::Write).is_err());
        assert!(resolve(&all, "~/Projects", &parts("KEEP/x"), Access::Write).is_err());
        assert!(resolve(&all, "~/Projects", &parts("other"), Access::Write).is_err());
        let got = resolve(&all, "~/Projects", &parts("keep/x"), Access::Read).expect("read");
        assert_eq!(got.rest, ["x"]);
    }

    #[test]
    fn other_instances_rules_and_unknown_roots_do_not_apply() {
        let all = rules(&json!({ "instances": { "vm2": { "folders": [{ "path": "~/Shared", "ops": ["read"] }] } } }))
            .expect("valid");
        assert!(resolve(&all, "~/Shared", &[], Access::Read).is_err());
        assert!(resolve(&all, "/Users/me/winvm-transfer/vm1", &[], Access::Read).is_err());
    }

    #[test]
    fn folders_outside_home_and_volumes_are_refused() {
        assert!(rules(
            &json!({ "winvm": { "folders": [{ "path": "/Users/Shared", "ops": ["read"] }] } })
        )
        .is_err());
        let all = rules(
            &json!({ "winvm": { "folders": [{ "path": "/Volumes/Stick", "ops": ["read"] }] } }),
        )
        .expect("valid");
        let stick = resolve(&all, "/Volumes/Stick", &parts("a"), Access::Read).expect("volume");
        assert_eq!(stick.base, Base::Volumes);
        assert_eq!(stick.root, ["Stick"]);
    }

    #[test]
    fn a_tilde_root_cannot_reach_library() {
        let all = rules(&json!({ "winvm": { "folders": [{ "path": "~", "ops": ["read"] }] } }))
            .expect("valid");
        assert!(resolve(&all, "~", &parts("Library/Keychains/x"), Access::Read).is_err());
        assert!(resolve(&all, "~", &parts("library/x"), Access::Read).is_err());
        assert!(resolve(&all, "~", &parts("Notes/x"), Access::Read).is_ok());
    }

    #[test]
    fn the_cli_and_the_keeper_decide_the_shared_fixtures_alike() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/core/tests/fixtures/agent-policy");
        let mut checked = 0;
        for file in fs::read_dir(&dir).expect("fixtures") {
            let file = file.expect("fixture").path();
            if file.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let text = fs::read_to_string(&file).expect("readable fixture");
            let cases: Vec<Value> = serde_json::from_str(&text).expect("fixture JSON");
            for case in cases {
                let name = format!("{}: {}", file.display(), case["name"]);
                let parsed = parse(Some(&case["agents"]), &home(), "vm1");
                if case["valid"] == Value::Bool(false) {
                    assert!(parsed.is_err(), "{name} should be refused");
                    checked += 1;
                    continue;
                }
                let all = parsed.unwrap_or_else(|e| panic!("{name}: {e}"));
                for q in case["queries"].as_array().into_iter().flatten() {
                    let path = q["path"].as_str().expect("path");
                    let access = if q["op"] == "read" {
                        Access::Read
                    } else {
                        Access::Write
                    };
                    let got = absolute(path, &home())
                        .and_then(|abs| place(&abs, &home()))
                        .ok_or_else(|| "unreachable".to_owned())
                        .and_then(|(base, parts)| decide(&all, base, &parts, access));
                    let what = format!("{name}: {} {path}", q["op"]);
                    let Ok(got) = got else {
                        assert_eq!(q["allowed"], false, "{what} was refused");
                        continue;
                    };
                    assert_eq!(q["allowed"], true, "{what} was allowed");
                    let id = if got.rule.layer == Layer::BuiltIn {
                        "transfer"
                    } else {
                        got.rule.path.as_str()
                    };
                    assert_eq!(q["rule"], id, "{what}");
                    assert_eq!(q["relative"], got.rest.join("/"), "{what}");
                    let again = resolve(&all, id, &got.rest, access).expect("by its rule id");
                    assert_eq!(again.rule, got.rule, "{what}");
                    checked += 1;
                }
            }
        }
        assert!(checked > 40, "only {checked} fixture checks ran");
    }

    #[test]
    fn instance_names_follow_winvms_rule() {
        assert!(valid_instance("vm-1.test_2"));
        for bad in ["", "-x", ".x", "a/b", "a b", &"x".repeat(65)] {
            assert!(!valid_instance(bad), "{bad}");
        }
    }
}
