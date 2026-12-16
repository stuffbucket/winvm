use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) fn state_home(winvm_home: Option<String>, home: Option<String>) -> Option<PathBuf> {
    match winvm_home.filter(|h| !h.is_empty()) {
        Some(h) => Some(PathBuf::from(h)),
        None => home.map(|h| Path::new(&h).join(".local/state/winvm")),
    }
}

fn activity_path(state: &Path, instance: &str) -> Option<PathBuf> {
    crate::is_instance_name(instance)
        .then(|| state.join("instances").join(instance).join("activity"))
}

fn touch(path: &Path) -> std::io::Result<()> {
    if !path.parent().is_some_and(Path::is_dir) {
        return Ok(());
    }
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    std::fs::write(path, format!("{ms} viewer input\n"))
}

#[tauri::command]
pub async fn note_input(instance: String) -> Result<(), String> {
    let state = state_home(std::env::var("WINVM_HOME").ok(), std::env::var("HOME").ok())
        .ok_or("no home folder")?;
    let path = activity_path(&state, &instance).ok_or("not an instance name")?;
    tauri::async_runtime::spawn_blocking(move || touch(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winvm_home_wins_over_the_default() {
        assert_eq!(
            state_home(Some("/w".into()), Some("/h".into())),
            Some(PathBuf::from("/w"))
        );
        assert_eq!(
            state_home(Some(String::new()), Some("/h".into())),
            Some(PathBuf::from("/h/.local/state/winvm"))
        );
        assert_eq!(state_home(None, None), None);
    }

    #[test]
    fn only_an_instance_name_makes_a_path() {
        let state = Path::new("/s");
        assert_eq!(
            activity_path(state, "default"),
            Some(PathBuf::from("/s/instances/default/activity"))
        );
        assert_eq!(activity_path(state, "../x"), None);
        assert_eq!(activity_path(state, "a/b"), None);
        assert_eq!(activity_path(state, ""), None);
    }

    #[test]
    fn touches_an_existing_instance_and_creates_no_folders() {
        let dir = std::env::temp_dir().join(format!("winvm-activity-{}", std::process::id()));
        let instance = dir.join("instances").join("t");
        std::fs::create_dir_all(&instance).expect("instance folder");
        touch(&instance.join("activity")).expect("touch");
        assert!(instance.join("activity").is_file());
        let gone = dir.join("instances").join("gone").join("activity");
        touch(&gone).expect("a missing instance is not an error");
        assert!(!gone.exists());
        assert!(!gone.parent().expect("parent").exists());
        std::fs::remove_dir_all(&dir).expect("clean up");
    }
}
