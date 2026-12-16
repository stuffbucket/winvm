use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(crate) fn config_dir(var: impl Fn(&str) -> Option<String>) -> Result<PathBuf, String> {
    if let Some(xdg) = var("XDG_CONFIG_HOME").filter(|v| Path::new(v).is_absolute()) {
        return Ok(PathBuf::from(xdg).join("winvm"));
    }
    let home = var("HOME")
        .filter(|v| !v.is_empty())
        .ok_or("HOME isn't set")?;
    Ok(PathBuf::from(home).join(".config").join("winvm"))
}

fn file() -> Result<PathBuf, String> {
    Ok(config_dir(|k| std::env::var(k).ok())?.join("settings.json"))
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

pub(crate) fn set_section(file: &Path, name: &str, value: &Value) -> Result<(), String> {
    let mut all = read_all(file)?;
    if value.is_null() {
        all.shift_remove(name);
    } else {
        all.insert(name.into(), value.clone());
    }
    write_all(file, &all)
}

static WRITING: Mutex<()> = Mutex::new(());

pub(crate) fn update<T>(change: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let _held = WRITING.lock().map_err(|e| e.to_string())?;
    change(&file()?)
}

pub(crate) fn flag(key: &str) -> Option<bool> {
    file()
        .and_then(|f| read_all(&f))
        .ok()
        .and_then(|all| all.get(key).and_then(Value::as_bool))
}

#[cfg(test)]
mod tests {
    use super::config_dir;
    use std::path::PathBuf;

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
