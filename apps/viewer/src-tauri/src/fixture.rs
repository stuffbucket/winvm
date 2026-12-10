use std::path::PathBuf;
use tauri::Manager;

pub const ENV: &str = "WINVM_FIXTURE_LABEL";
const MAX_LABEL: usize = 80;

pub fn label() -> Option<String> {
    let value = std::env::var(ENV).ok()?;
    let value = value.trim();
    if value.is_empty() || value.chars().count() > MAX_LABEL || value.chars().any(char::is_control)
    {
        return None;
    }
    Some(value.to_owned())
}

pub fn app_data_dir() -> Option<PathBuf> {
    label()?;
    let home = std::env::var_os("WINVM_HOME")?;
    if home.is_empty() {
        return None;
    }
    Some(PathBuf::from(home).join("app"))
}

pub fn apply_main(app: &tauri::App) {
    if let (Some(value), Some(main)) = (label(), app.get_webview_window("main")) {
        let _ = main.set_title(&format!("TEST - {value} - winvm"));
    }
}

#[tauri::command]
pub fn fixture_label() -> Option<String> {
    label()
}
