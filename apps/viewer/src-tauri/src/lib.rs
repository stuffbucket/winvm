mod about;
mod activity;
mod agent;
mod agentaccess;
mod checkpoints;
mod close;
mod dragout;
mod events;
mod fixture;
mod keytap;
mod liveresize;
mod notifications;
mod settings;
mod sidecar;
pub mod terminate;
mod usage;
mod windows;
mod windows_media;

use serde::{Deserialize, Serialize};
use sidecar::{Finished, Output, SidecarFailure};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::async_runtime::Receiver;
use tauri::menu::{
    Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::webview::PageLoadEvent;
use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::oneshot;
use tokio::time::timeout;

const VERBS: &[&str] = &[
    "status",
    "info",
    "doctor",
    "start",
    "stop",
    "stow",
    "reboot",
    "pause",
    "resume",
    "kill",
    "open",
    "setup",
    "exec",
    "put",
    "get",
    "dir",
    "mkdir",
    "mv",
    "cp",
    "rm",
    "save",
    "load",
    "list",
    "show",
    "edit",
    "protect",
    "unprotect",
    "delete",
    "help",
    "terminal",
    "config",
    "display",
    "create",
    "destroy",
    "mcp",
    "agents",
    "sleep",
    "wake",
    "lock",
    "settings",
    "files",
    "share",
    "note",
    "events",
    "reconcile",
    "version",
];

fn permitted(args: &[String]) -> Result<(), String> {
    match args.first() {
        Some(verb) if VERBS.contains(&verb.as_str()) => {}
        _ => {
            return Err(format!(
                "not a winvm command this app runs: {:?}",
                args.first()
            ))
        }
    }
    if events::follows(args) && !follows_one_op(args) {
        return Err("`winvm events --follow` never ends, so the app runs it once, as its event stream, not as a command".into());
    }
    Ok(())
}

fn is_instance_name(name: &str) -> bool {
    let mut chars = name.chars();
    (1..=64).contains(&name.len())
        && chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn follows_one_op(args: &[String]) -> bool {
    match args {
        [events, i, name, op_flag, id, json, follow] => {
            events == "events"
                && i == "-i"
                && is_instance_name(name)
                && op_flag == "--op"
                && close::is_op_id(id)
                && json == "--json"
                && follow == "--follow"
        }
        _ => false,
    }
}

#[cfg(test)]
mod command_allowlist_tests {
    use super::{
        events, is_stateful_main_menu_item, logs_folder, mcp_http_args, mcp_http_ready, permitted,
        sidecar, VERBS,
    };
    use std::path::Path;

    #[test]
    fn native_menu_state_reaches_machine_and_window_actions() {
        for id in [
            "vm-start",
            "view-details",
            "new-tab",
            "checkpoints",
            "rename-window",
            "capture-keyboard",
            "settings",
        ] {
            assert!(is_stateful_main_menu_item(id), "missing {id}");
        }
        assert!(!is_stateful_main_menu_item("check-updates"));
    }

    #[test]
    fn starts_the_fixed_streamable_http_endpoint() {
        assert_eq!(
            mcp_http_args("demo"),
            ["mcp", "serve", "-i", "demo", "--port", "4241"].map(String::from)
        );
    }

    #[test]
    fn recognizes_only_the_fixed_streamable_http_handshake() {
        assert!(mcp_http_ready(
            r#"{"url":"http://127.0.0.1:4241/mcp","token":"secret"}"#
        ));
        assert!(!mcp_http_ready(
            r#"{"url":"http://127.0.0.1:4141/mcp","token":"secret"}"#
        ));
        assert!(!mcp_http_ready(r#"{"url":"http://127.0.0.1:4241/mcp"}"#));
    }

    #[test]
    fn opens_the_general_logs_folder_from_the_core_owned_setup_log_path() {
        assert_eq!(
            logs_folder(Path::new("/state/logs/windows-setup.log")),
            Ok(Path::new("/state/logs"))
        );
        assert!(logs_folder(Path::new("logs/windows-setup.log")).is_err());
    }

    #[test]
    fn permits_every_close_policy_command_without_timing_out_vm_mutations() {
        for verb in ["stow", "stop"] {
            assert!(
                VERBS.contains(&verb),
                "{verb} must be available to the close flow"
            );
            assert_eq!(
                sidecar::timeout_for(&[verb.to_owned()]),
                None,
                "{verb} must not be killed mid-mutation"
            );
        }
        assert!(
            VERBS.contains(&"config"),
            "remembering a close policy needs config"
        );
    }

    #[test]
    fn runs_the_event_stream_only_as_the_stream_and_reconcile_without_a_deadline() {
        let args = |a: &[&str]| a.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert!(permitted(&args(&["events", "--json", "--since=eyJ2IjoxfQ"])).is_ok());
        assert_eq!(
            sidecar::timeout_for(&args(&["events", "--json"])),
            Some(sidecar::READ_TIMEOUT)
        );
        let stream = events::stream_args(None);
        assert!(
            permitted(&stream).is_err(),
            "a follow through `winvm` would never return"
        );
        assert_eq!(
            sidecar::timeout_for(&stream),
            None,
            "the stream has no deadline"
        );
        assert!(permitted(&args(&["reconcile", "-i", "demo"])).is_ok());
        assert_eq!(
            sidecar::timeout_for(&args(&["reconcile", "-i", "demo"])),
            None
        );
        assert!(permitted(&args(&["serve", "-i", "demo"])).is_err());
        assert!(permitted(&[]).is_err());
        for verb in ["list", "show", "edit", "protect", "unprotect", "delete"] {
            assert!(
                permitted(&args(&[verb, "save", "-i", "demo"])).is_ok(),
                "{verb}"
            );
        }
        for old in ["ls", "saves", "snapshots"] {
            assert!(permitted(&args(&[old, "-i", "demo"])).is_err(), "{old}");
        }
    }

    #[test]
    fn runs_the_remount_the_app_asks_for_after_a_failed_idle_stow_without_a_deadline() {
        let remount = ["files", "remount", "-i", "demo"]
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>();
        assert!(permitted(&remount).is_ok());
        assert_eq!(
            sidecar::timeout_for(&remount),
            None,
            "a remount waits for the instance and for the mount, so it has no deadline"
        );
    }

    const OP: &str = "0b9c2f1e-7d3a-4e5b-9c8d-112233445566";

    #[test]
    fn follows_one_op_of_one_machine_to_its_end_and_nothing_wider() {
        let args = |a: &[&str]| a.iter().map(ToString::to_string).collect::<Vec<_>>();
        let follow_op = args(&["events", "-i", "demo", "--op", OP, "--json", "--follow"]);
        assert!(permitted(&follow_op).is_ok());
        assert_eq!(sidecar::timeout_for(&follow_op), None);
        assert!(permitted(&args(&["events", "-i", "demo", "--op", OP, "--json"])).is_ok());
        for refused in [
            &["events", "--json", "--follow"][..],
            &["events", "-i", "demo", "--json", "--follow"],
            &[
                "events", "-i", "demo", "--op", "short", "--json", "--follow",
            ],
            &[
                "events",
                "-i",
                "demo",
                "--op",
                "has space in it",
                "--json",
                "--follow",
            ],
            &["events", "-i", "../etc", "--op", OP, "--json", "--follow"],
            &["events", "-i", "", "--op", OP, "--json", "--follow"],
            &["events", "-i", "demo", "--op", OP, "--follow"],
            &[
                "events",
                "-i",
                "demo",
                "--op",
                OP,
                "--json",
                "--follow",
                "--since=start",
            ],
            &["events", "--op", OP, "-i", "demo", "--json", "--follow"],
        ] {
            assert!(permitted(&args(refused)).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn runs_every_verb_the_app_names_with_an_op_id() {
        let args = |a: &[&str]| a.iter().map(ToString::to_string).collect::<Vec<_>>();
        for verb in [
            "start", "stop", "reboot", "pause", "resume", "sleep", "wake", "lock", "kill", "save",
            "load", "stow",
        ] {
            assert!(
                permitted(&args(&[verb, "-i", "demo", "--op-id", OP])).is_ok(),
                "{verb}"
            );
        }
    }
}

#[tauri::command]
async fn winvm(app: tauri::AppHandle, args: Vec<String>) -> Result<Output, Box<SidecarFailure>> {
    permitted(&args)
        .map_err(|why| Box::new(SidecarFailure::rejected(&sidecar::operation_of(&args), why)))?;
    sidecar::run_sidecar(&app, &args, sidecar::timeout_for(&args)).await
}

fn mcp_http_args(instance: &str) -> [String; 6] {
    ["mcp", "serve", "-i", instance, "--port", "4241"].map(String::from)
}

fn mcp_http_ready(stdout: &str) -> bool {
    stdout.contains("\"url\":\"http://127.0.0.1:4241/mcp\"") && stdout.contains("\"token\":")
}

const MCP_STOP_TIMEOUT: Duration = Duration::from_secs(5);
const MCP_STOPPED_EVENT: &str = "mcp-http-stopped";

struct SharedProcess {
    child: CommandChild,
    done: oneshot::Receiver<()>,
}

#[derive(Default)]
struct Sharing(Mutex<Option<SharedProcess>>);

async fn stop_sharing(sharing: &Sharing) -> Result<(), String> {
    let Some(mut process) = sharing.0.lock().map_err(|e| e.to_string())?.take() else {
        return Ok(());
    };
    let pid = process.child.pid();
    let terminated = sidecar::terminate_child(pid);
    if timeout(MCP_STOP_TIMEOUT, &mut process.done).await.is_ok() {
        return Ok(());
    }
    process
        .child
        .kill()
        .map_err(|e| format!("MCP server {pid} did not stop: {e}"))?;
    Err(terminated
        .err()
        .unwrap_or_else(|| format!("MCP server {pid} did not stop after SIGTERM")))
}

async fn watch_sharing(
    app: tauri::AppHandle,
    pid: u32,
    mut events: Receiver<CommandEvent>,
    done: oneshot::Sender<()>,
) {
    while let Some(event) = events.recv().await {
        if matches!(event, CommandEvent::Terminated(_)) {
            break;
        }
    }
    let sharing = app.state::<Sharing>();
    let current = sharing
        .0
        .lock()
        .ok()
        .and_then(|mut process| {
            (process.as_ref().map(|p| p.child.pid()) == Some(pid)).then(|| process.take())
        })
        .flatten();
    if current.is_some() {
        let _ = app.emit(MCP_STOPPED_EVENT, ());
    }
    let _ = done.send(());
}

#[tauri::command]
async fn share_start(
    app: tauri::AppHandle,
    instance: String,
) -> Result<Output, Box<SidecarFailure>> {
    let sharing = app.state::<Sharing>();
    stop_sharing(&sharing)
        .await
        .map_err(|e| Box::new(SidecarFailure::rejected("mcp serve", e)))?;
    let args = mcp_http_args(&instance);
    let ready = mcp_http_ready;
    match sidecar::start_sidecar(&app, &args, sidecar::SHARE_HANDSHAKE_TIMEOUT, &ready).await? {
        Finished::Exited(out) => Ok(out),
        Finished::Ready {
            output,
            child,
            events,
        } => {
            let pid = child.pid();
            let (done_tx, done_rx) = oneshot::channel();
            *sharing
                .0
                .lock()
                .map_err(|e| SidecarFailure::rejected("mcp serve", e.to_string()))? =
                Some(SharedProcess {
                    child,
                    done: done_rx,
                });
            tauri::async_runtime::spawn(watch_sharing(app, pid, events, done_tx));
            Ok(output)
        }
    }
}

#[tauri::command]
async fn share_stop(app: tauri::AppHandle) -> Result<(), String> {
    stop_sharing(&app.state::<Sharing>()).await
}

const TERMINAL: &str = "terminal";
const SHELLS: &[&str] = &["pwsh", "powershell", "cmd"];

#[derive(Clone, Deserialize, Serialize)]
struct TerminalRequest {
    instance: String,
    shell: String,
    cwd: Option<String>,
    #[serde(default)]
    installed: Option<Vec<String>>,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Default)]
struct TerminalRequests(Mutex<Vec<TerminalRequest>>);

fn show_terminal(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(TERMINAL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return app
            .emit_to(TERMINAL, "terminal-open", ())
            .map_err(|e| e.to_string());
    }
    let mut builder =
        WebviewWindowBuilder::new(app, TERMINAL, WebviewUrl::App("terminal.html".into()))
            .title("Terminal")
            .inner_size(windows::TERMINAL.width, windows::TERMINAL.height)
            .min_inner_size(windows::TERMINAL.min_width, windows::TERMINAL.min_height)
            .visible(false);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(
                windows::TRAFFIC_LIGHTS.0,
                windows::TRAFFIC_LIGHTS.1,
            ));
    }
    if let Some((x, y)) = beside_main(app, windows::TERMINAL) {
        builder = builder.position(x, y);
    }
    builder.build().map(|_| ()).map_err(|e| e.to_string())
}

fn beside_main(app: &tauri::AppHandle, spec: windows::Spec) -> Option<(f64, f64)> {
    let main = app.get_webview_window("main")?;
    let monitor = main.current_monitor().ok()??;
    let scale = monitor.scale_factor();
    let at = main.outer_position().ok()?.to_logical::<f64>(scale);
    let size = main.outer_size().ok()?.to_logical::<f64>(scale);
    let area = monitor.work_area();
    let screen_at = area.position.to_logical::<f64>(scale);
    let screen = area.size.to_logical::<f64>(scale);
    windows::beside(
        windows::Rect {
            x: at.x,
            y: at.y,
            width: size.width,
            height: size.height,
        },
        windows::Rect {
            x: screen_at.x,
            y: screen_at.y,
            width: screen.width,
            height: screen.height,
        },
        spec,
    )
}

#[tauri::command]
async fn terminal_open(app: tauri::AppHandle, request: TerminalRequest) -> Result<(), String> {
    if !SHELLS.contains(&request.shell.as_str()) {
        return Err(format!("not a shell this app opens: {}", request.shell));
    }
    app.state::<TerminalRequests>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .push(request);
    show_terminal(&app)
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "tauri injects the AppHandle by value; a command cannot take a reference to it"
)]
fn terminal_take(app: tauri::AppHandle) -> Vec<TerminalRequest> {
    app.state::<TerminalRequests>()
        .0
        .lock()
        .map(|mut q| std::mem::take(&mut *q))
        .unwrap_or_default()
}

fn focused_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
}

fn files_label(instance: &str) -> String {
    let safe: String = instance
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("files-{safe}")
}

fn query_value(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[tauri::command]
async fn files_open(
    app: tauri::AppHandle,
    instance: String,
    title: Option<String>,
) -> Result<(), String> {
    if instance.is_empty() || instance.len() > 64 {
        return Err("no instance named".into());
    }
    let label = files_label(&instance);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let shown = title.clone().unwrap_or_else(|| instance.clone());
    let url = format!(
        "files.html?instance={}&title={}",
        query_value(&instance),
        query_value(title.as_deref().unwrap_or(""))
    );
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(format!("Files in Windows — {shown}"))
        .inner_size(windows::FILES.width, windows::FILES.height)
        .min_inner_size(windows::FILES.min_width, windows::FILES.min_height)
        .visible(false);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(
                windows::TRAFFIC_LIGHTS.0,
                windows::TRAFFIC_LIGHTS.1,
            ));
    }
    if let Some((x, y)) = beside_main(&app, windows::FILES) {
        builder = builder.position(x, y);
    } else {
        builder = builder.center();
    }
    builder.build().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn copy_text(text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut child = std::process::Command::new("/usr/bin/pbcopy")
        .env("LANG", "en_US.UTF-8")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    child
        .stdin
        .take()
        .ok_or("pbcopy has no stdin")?
        .write_all(text.as_bytes())
        .map_err(|e| e.to_string())?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn read_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let out = std::process::Command::new("/usr/bin/pbpaste")
            .args(["-Prefer", "txt"])
            .env("LANG", "en_US.UTF-8")
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).into_owned());
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn home_dir() -> Result<String, String> {
    std::env::var("HOME").map_err(|e| e.to_string())
}

#[tauri::command]
fn downloads_dir() -> Result<String, String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    Ok(Path::new(&home).join("Downloads").display().to_string())
}

#[tauri::command]
fn unused_path(dir: &str, name: &str, folder: bool) -> String {
    let dir = Path::new(dir);
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 && !folder => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mut path = dir.join(name);
    let mut n = 2;
    while path.symlink_metadata().is_ok() {
        path = dir.join(format!("{stem} {n}{ext}"));
        n += 1;
    }
    path.display().to_string()
}

#[tauri::command]
fn reveal(path: &str) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn cli_link(home: &Path) -> std::path::PathBuf {
    home.join(".local").join("bin").join("winvm")
}

fn open_folder_path(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(format!("not a folder: {}", dir.display()));
    }
    std::process::Command::new("/usr/bin/open")
        .arg("--")
        .arg(dir)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn open_folder(path: &str) -> Result<(), String> {
    open_folder_path(Path::new(path))
}

#[tauri::command]
fn install_cli() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let cli = exe
        .parent()
        .ok_or("the app has no Contents/MacOS directory")?
        .join("winvm");
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let link = cli_link(Path::new(&home));
    if let Some(bin) = link.parent() {
        std::fs::create_dir_all(bin).map_err(|e| e.to_string())?;
    }
    match std::fs::symlink_metadata(&link) {
        Ok(m) if m.file_type().is_symlink() => {
            std::fs::remove_file(&link).map_err(|e| e.to_string())?;
        }
        Ok(_) => {
            return Err(format!(
                "{} exists and is not a link, so it was left alone",
                link.display()
            ))
        }
        Err(_) => {}
    }
    std::os::unix::fs::symlink(&cli, &link).map_err(|e| e.to_string())?;
    Ok(link.display().to_string())
}

#[derive(Default)]
struct Updating(AtomicBool);

fn check_for_update(app: tauri::AppHandle, asked: bool) {
    if app.state::<Updating>().0.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let found = tauri::async_runtime::block_on(async { app.updater()?.check().await });
        match found {
            Ok(Some(update)) if !asked && notifications::announce_update(&app, &update.version) => {
            }
            Ok(Some(update)) => {
                let install = app
                    .dialog()
                    .message(format!(
                        "winvm {} is available. You have {}. Install it now? winvm restarts when it's done.",
                        update.version, update.current_version
                    ))
                    .title("Update available")
                    .buttons(MessageDialogButtons::OkCancelCustom("Install and Restart".into(), "Later".into()))
                    .blocking_show();
                if install {
                    let done = tauri::async_runtime::block_on(
                        update.download_and_install(|_, _| {}, || {}),
                    );
                    match done {
                        Ok(()) => {
                            if app.state::<close::CloseCoordinator>().wait_to_restart() {
                                let _ = tauri::async_runtime::block_on(stop_sharing(
                                    &app.state::<Sharing>(),
                                ));
                                events::stop(&app);
                                app.restart();
                            }
                        }
                        Err(e) => {
                            app.dialog()
                                .message(format!("The update didn't install: {e}"))
                                .title("Update failed")
                                .kind(MessageDialogKind::Error)
                                .blocking_show();
                        }
                    }
                }
            }
            Ok(None) if asked => {
                app.dialog()
                    .message(format!(
                        "winvm {} is the latest version.",
                        app.package_info().version
                    ))
                    .title("No update")
                    .blocking_show();
            }
            Err(e) if asked => {
                app.dialog()
                    .message(format!("Couldn't check for updates: {e}"))
                    .title("Update check failed")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
            }
            _ => {}
        }
        app.state::<Updating>().0.store(false, Ordering::SeqCst);
    });
}

fn logs_folder(setup_log: &Path) -> Result<&Path, String> {
    if !setup_log.is_absolute() {
        return Err("winvm returned a relative setup log path".into());
    }
    setup_log
        .parent()
        .ok_or_else(|| "the setup log has no parent folder".into())
}

async fn open_logs_in_finder(app: tauri::AppHandle) -> Result<(), String> {
    let setup_log = windows_media::windows_setup_log(app.clone())
        .await
        .map_err(|error| error.message.clone())?;
    let folder = logs_folder(&setup_log)?;
    std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    open_folder_path(folder)
}

fn request_open_logs(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        if let Err(message) = tauri::async_runtime::block_on(open_logs_in_finder(app.clone())) {
            app.dialog()
                .message(format!("The logs folder couldn't be opened: {message}"))
                .title("Open Logs Failed")
                .kind(MessageDialogKind::Error)
                .blocking_show();
        }
    });
}

const MACHINE_ACTIONS: &[(&str, &str)] = &[
    ("vm-choose", "Choose Machine…"),
    ("vm-new", "New Machine…"),
    ("vm-delete", "Delete Machine…"),
    ("vm-start", "Start / Recall"),
    ("vm-stop", "Shut Down…"),
    ("vm-reboot", "Restart…"),
    ("vm-pause", "Pause"),
    ("vm-resume", "Resume / Wake"),
    ("vm-sleep", "Sleep"),
    ("vm-lock", "Lock Windows"),
    ("vm-save", "Save Now"),
    ("vm-files", "Files in Windows…"),
    ("vm-files-menu", "Windows Folders in Finder…"),
    ("vm-shells", "Terminal Shells and Folders…"),
    ("vm-share", "Use with Claude…"),
    ("vm-kill", "Force Stop…"),
];
const VIEW_ACTIONS: &[(&str, &str)] = &[
    ("view-actual-size", "Actual Size / Fit"),
    ("view-screen-sharing", "Open in Screen Sharing"),
    ("view-details", "Show / Hide Details"),
    ("view-pause-overlay", "Show / Hide Pause Overlay"),
];

const SCREEN_SIZE_MENU: &str = "view-screen-size";
const SCREEN_SIZE_PREFIX: &str = "view-screen-size-";
const OPEN_LOGS_ID: &str = "open-logs";

#[derive(Deserialize)]
struct ScreenPreset {
    width: u32,
    height: u32,
    label: String,
}

fn screen_presets() -> Vec<ScreenPreset> {
    serde_json::from_str(include_str!("../../screen-sizes.json"))
        .expect("the checked-in screen-sizes.json must be valid")
}

fn screen_size_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let menu = Submenu::with_id(app, SCREEN_SIZE_MENU, "Screen Size", false)?;
    for preset in screen_presets() {
        let id = format!("{SCREEN_SIZE_PREFIX}{}x{}", preset.width, preset.height);
        menu.append(&MenuItem::with_id(
            app,
            id,
            preset.label,
            true,
            None::<&str>,
        )?)?;
    }
    Ok(menu)
}

#[derive(Default)]
struct CheckpointPresentation(Mutex<bool>);

#[tauri::command]
async fn set_checkpoint_presentation(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, CheckpointPresentation>,
    enabled: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("checkpoint presentation belongs to the main window".into());
    }
    let mut entered = state.0.lock().map_err(|e| e.to_string())?;
    if enabled {
        if !*entered && !window.is_fullscreen().map_err(|e| e.to_string())? {
            window
                .set_simple_fullscreen(true)
                .map_err(|e| e.to_string())?;
            *entered = true;
        }
    } else if *entered {
        window
            .set_simple_fullscreen(false)
            .map_err(|e| e.to_string())?;
        *entered = false;
    }
    Ok(())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "tauri injects WebviewWindow by value; a command cannot take a reference"
)]
fn set_display_size(
    window: tauri::WebviewWindow,
    current_width: f64,
    current_height: f64,
    target_width: f64,
    target_height: f64,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("display sizing belongs to the main window".into());
    }
    if [current_width, current_height, target_width, target_height]
        .iter()
        .any(|n| !n.is_finite() || *n <= 0.0)
    {
        return Err("display sizes must be positive finite numbers".into());
    }
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let inner = window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let target = windows::inner_for_display(
        windows::Size {
            width: inner.width,
            height: inner.height,
        },
        windows::Size {
            width: current_width,
            height: current_height,
        },
        windows::Size {
            width: target_width,
            height: target_height,
        },
    );
    let work = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("the window has no monitor")?
        .work_area()
        .size
        .to_logical::<f64>(scale);
    if !windows::size_fits(
        target,
        windows::Size {
            width: work.width,
            height: work.height,
        },
    ) {
        return Err(format!(
            "that screen size needs a {:.0}×{:.0} window; this display has {:.0}×{:.0} points",
            target.width, target.height, work.width, work.height
        ));
    }
    window
        .set_size(tauri::LogicalSize::new(target.width, target.height))
        .map_err(|e| e.to_string())
}

fn is_stateful_main_menu_item(id: &str) -> bool {
    MACHINE_ACTIONS
        .iter()
        .chain(VIEW_ACTIONS)
        .any(|(key, _)| *key == id)
        || matches!(
            id,
            "settings"
                | "new-tab"
                | "checkpoints"
                | "rename-window"
                | SCREEN_SIZE_MENU
                | "capture-keyboard"
                | "release-keyboard"
                | "allow-system-keys"
                | "send-windows-key"
                | "send-ctrl-alt-delete"
        )
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "tauri injects the AppHandle by value; a command cannot take a reference to it"
)]
fn set_main_menu_state(
    app: tauri::AppHandle,
    enabled: std::collections::HashMap<String, bool>,
) -> tauri::Result<()> {
    if let Some(menu) = app.menu() {
        for (id, on) in enabled {
            if is_stateful_main_menu_item(&id) {
                if let Some(item) = menu.get(&id).and_then(|i| i.as_menuitem().cloned()) {
                    item.set_enabled(on)?;
                }
            }
        }
    }
    Ok(())
}

fn input_menu(app: &tauri::AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let capture = MenuItem::with_id(
        app,
        "capture-keyboard",
        "Capture Keyboard",
        true,
        None::<&str>,
    )?;
    let windows_key = MenuItem::with_id(
        app,
        "send-windows-key",
        "Send Windows Key",
        true,
        None::<&str>,
    )?;
    let ctrl_alt_delete = MenuItem::with_id(
        app,
        "send-ctrl-alt-delete",
        "Send Ctrl-Alt-Delete",
        true,
        None::<&str>,
    )?;
    let release = MenuItem::with_id(
        app,
        "release-keyboard",
        "Release Keyboard",
        true,
        None::<&str>,
    )?;
    let system_keys = MenuItem::with_id(
        app,
        "allow-system-keys",
        "Allow System Shortcuts in Windows…",
        false,
        None::<&str>,
    )?;
    Submenu::with_items(
        app,
        "Input",
        true,
        &[
            &capture,
            &PredefinedMenuItem::separator(app)?,
            &windows_key,
            &ctrl_alt_delete,
            &PredefinedMenuItem::separator(app)?,
            &release,
            &system_keys,
        ],
    )
}

fn append_actions(
    app: &tauri::AppHandle,
    submenu: &Submenu<tauri::Wry>,
    actions: &[(&str, &str)],
) -> tauri::Result<()> {
    for (id, label) in actions {
        if matches!(*id, "vm-start" | "vm-save" | "vm-kill") {
            submenu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        submenu.append(&MenuItem::with_id(app, *id, *label, false, None::<&str>)?)?;
        if *id == "view-actual-size" {
            submenu.append(&screen_size_menu(app)?)?;
        }
    }
    Ok(())
}

fn configure_action_menus(app: &tauri::AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    let machine = Submenu::new(app, "Machine", true)?;
    append_actions(app, &machine, MACHINE_ACTIONS)?;
    menu.insert(&machine, menu.items()?.len().saturating_sub(2))?;

    if let Some(view) = menu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|submenu| submenu.text().is_ok_and(|text| text == "View"))
    {
        for item in view.items()? {
            view.remove(&item)?;
        }
        append_actions(app, &view, VIEW_ACTIONS)?;
        view.append_items(&[
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ])?;
    }
    Ok(())
}

fn configure_app_menu(app: &tauri::AppHandle, app_menu: &Submenu<tauri::Wry>) -> tauri::Result<()> {
    about::replace_menu_item(app, app_menu)?;
    if let Some(quit) = app_menu.items()?.last().filter(|item| {
        item.as_predefined_menuitem()
            .is_some_and(|item| item.text().is_ok_and(|text| text.starts_with("Quit")))
    }) {
        app_menu.remove(quit)?;
        let name = app.package_info().name.clone();
        app_menu.append(&MenuItem::with_id(
            app,
            close::QUIT_ID,
            format!("Quit {name}"),
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    let updates = MenuItem::with_id(
        app,
        "check-updates",
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    let install = MenuItem::with_id(
        app,
        "install-cli",
        "Install Command Line Tool…",
        true,
        None::<&str>,
    )?;
    let open_logs =
        MenuItem::with_id(app, OPEN_LOGS_ID, "Open Logs in Finder", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    app_menu.insert(&install, 1)?;
    app_menu.insert(&updates, 1)?;
    app_menu.insert(&settings, 4)?;
    app_menu.insert(&open_logs, 5)?;
    app_menu.insert(&PredefinedMenuItem::separator(app)?, 6)?;
    Ok(())
}

fn menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let new_tab = MenuItem::with_id(
        app,
        "new-tab",
        "New Terminal Tab",
        true,
        Some("CmdOrCtrl+T"),
    )?;
    let checkpoints = MenuItem::with_id(
        app,
        "checkpoints",
        "Saves…",
        true,
        Some("CmdOrCtrl+Shift+T"),
    )?;
    let close = MenuItem::with_id(app, "close", "Close", true, Some("CmdOrCtrl+W"))?;
    let file = menu
        .items()?
        .into_iter()
        .filter_map(|i| i.as_submenu().cloned())
        .find(|m| m.text().is_ok_and(|t| t == "File"));
    if let Some(file) = file {
        for item in file.items()? {
            file.remove(&item)?;
        }
        file.append_items(&[
            &new_tab,
            &checkpoints,
            &PredefinedMenuItem::separator(app)?,
            &close,
        ])?;
    }
    let rename = MenuItem::with_id(app, "rename-window", "Rename Window…", true, None::<&str>)?;
    if let Some(window) = menu
        .get(WINDOW_SUBMENU_ID)
        .and_then(|i| i.as_submenu().cloned())
    {
        if window.items()?.len() == 4 {
            window.remove_at(3)?;
            window.remove_at(2)?;
        }
        window.append_items(&[&PredefinedMenuItem::separator(app)?, &rename])?;
    }
    let reference = MenuItem::with_id(
        app,
        "reference",
        "winvm Command Reference",
        true,
        Some("CmdOrCtrl+Shift+/"),
    )?;
    configure_action_menus(app, &menu)?;
    let input = input_menu(app)?;
    let input_index = menu.items()?.len().saturating_sub(2);
    menu.insert(&input, input_index)?;
    if let Some(app_menu) = menu
        .items()?
        .first()
        .and_then(|item| item.as_submenu().cloned())
    {
        configure_app_menu(app, &app_menu)?;
    }
    if let Some(help) = menu
        .get(HELP_SUBMENU_ID)
        .and_then(|i| i.as_submenu().cloned())
    {
        help.append(&reference)?;
    }
    Ok(menu)
}

#[tauri::command]
fn trace(line: &str) {
    eprintln!("{line}");
}

fn handle_menu(app: &tauri::AppHandle, event: &tauri::menu::MenuEvent) {
    let id = event.id().as_ref();
    if matches!(
        id,
        "install-cli"
            | "reference"
            | "capture-keyboard"
            | "release-keyboard"
            | "send-windows-key"
            | "send-ctrl-alt-delete"
    ) {
        let _ = app.emit("menu", id);
    } else if close::is_quit(id) {
        close::request(app);
    } else if id == "new-tab" || id == "close" {
        let focused = focused_window(app);
        match (
            id,
            close::route_close(focused.as_ref().map(tauri::WebviewWindow::label), TERMINAL),
        ) {
            (_, close::CloseRoute::TerminalTab) => {
                let _ = app.emit_to(
                    TERMINAL,
                    "terminal-menu",
                    if id == "new-tab" {
                        "new-tab"
                    } else {
                        "close-tab"
                    },
                );
            }
            ("close", close::CloseRoute::Viewer) => {
                close::request(app);
            }
            ("close", close::CloseRoute::Window) => {
                if let Some(w) = focused {
                    let _ = w.close();
                }
            }
            ("new-tab", _) => {
                let _ = app.emit_to("main", "menu", "new-terminal");
            }
            _ => {}
        }
    } else if id == OPEN_LOGS_ID {
        request_open_logs(app.clone());
    } else if id == "rename-window" {
        match focused_window(app) {
            Some(w) if w.label() == TERMINAL => {
                let _ = app.emit_to(TERMINAL, "terminal-menu", "rename-tab");
            }
            _ => {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.unminimize();
                    let _ = main.show();
                    let _ = main.set_focus();
                }
                let _ = app.emit_to("main", "menu", "rename-window");
            }
        }
    } else if id == "checkpoints"
        || id == "settings"
        || id == "allow-system-keys"
        || id.starts_with("vm-")
        || id.starts_with("view-")
    {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
        }
        let _ = app.emit_to("main", "menu", id);
    } else if id == "check-updates" {
        check_for_update(app.clone(), true);
    } else if about::is_menu(id) {
        about::show(app);
    }
}

fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if close::closes_viewer(window.label()) && close::request(window.app_handle()) {
            api.prevent_close();
        }
    }
    if let (WindowEvent::Focused(false) | WindowEvent::Destroyed, keytap::WINDOW) =
        (event, window.label())
    {
        if let Some(tap) = window.try_state::<keytap::KeyTap>() {
            tap.release();
        }
    }
    if let (WindowEvent::Destroyed, TERMINAL) = (event, window.label()) {
        if let Ok(mut queue) = window.state::<TerminalRequests>().0.lock() {
            queue.clear();
        }
    }
}

#[expect(
    clippy::missing_panics_doc,
    reason = "run is the binary's entry point rather than an API, and its only panic is a startup failure the app cannot continue past"
)]
#[expect(
    clippy::too_many_lines,
    reason = "run declares the app's complete lifecycle in one auditable builder chain"
)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_native_notify::init())
        .manage(notifications::Notifications::default())
        .manage(Sharing::default())
        .manage(Updating::default())
        .manage(close::CloseCoordinator::default())
        .manage(TerminalRequests::default())
        .manage(CheckpointPresentation::default())
        .manage(agent::Agents::default())
        .manage(events::AppStream::default())
        .manage(keytap::KeyTap::default())
        .menu(menu)
        .on_window_event(on_window_event)
        .on_page_load(|webview, payload| {
            if webview.label() == keytap::WINDOW && payload.event() == PageLoadEvent::Started {
                webview.state::<keytap::KeyTap>().restart();
            }
        })
        .on_menu_event(|app, event| handle_menu(app, &event))
        .setup(|app| {
            let handle = app.handle().clone();
            terminate::settle_install(
                terminate::install(move |quit| close::should_terminate(&handle, quit)),
                terminate::Fatality::of_this_build(),
            )?;
            fixture::apply_main(app);
            if let Some(main) = app.get_webview_window("main") {
                liveresize::watch(&main);
            }
            keytap::watch(app.handle());
            if let Some(dir) = fixture::app_data_dir() {
                app.state::<close::CloseCoordinator>()
                    .open_journal(dir.join(close::JOURNAL));
            } else {
                match app.path().app_data_dir() {
                    Ok(dir) => app
                        .state::<close::CloseCoordinator>()
                        .open_journal(dir.join(close::JOURNAL)),
                    Err(e) => close::note(&format!(
                        "winvm: no folder for the close's notes, so a close cut short is not reported later: {e}"
                    )),
                }
            }
            events::start(app.handle());
            notifications::start(app.handle());
            if !cfg!(debug_assertions) && fixture::label().is_none() {
                check_for_update(app.handle().clone(), false);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            winvm,
            install_cli,
            about::installed_cli,
            about::open_link,
            share_start,
            share_stop,
            downloads_dir,
            unused_path,
            reveal,
            open_folder,
            terminal_open,
            terminal_take,
            agent::agent_fetch,
            agentaccess::agents_apply,
            checkpoints::checkpoint_image,
            usage::instance_usage,
            activity::note_input,
            files_open,
            copy_text,
            read_text,
            home_dir,
            dragout::files_drag_out,
            trace,
            keytap::system_keys,
            keytap::system_keys_channel,
            keytap::system_keys_status,
            keytap::open_accessibility_settings,
            close::close_state,
            close::close_start,
            close::close_at,
            close::close_resolved,
            close::close_run,
            close::close_wait,
            close::close_forget,
            close::close_cancel,
            close::close_complete,
            set_display_size,
            set_main_menu_state,
            set_checkpoint_presentation,
            events::events_state,
            fixture::fixture_label,
            notifications::notifications_status,
            notifications::notifications_allow,
            notifications::notifications_open_settings,
            notifications::notifications_take_target,
            windows_media::windows_image_build,
            windows_media::windows_iso_folder,
            windows_media::windows_media_download,
            windows_media::windows_media_state,
            windows_media::windows_setup_log
        ])
        .build(tauri::generate_context!())
        .expect("winvm could not start")
        .run(|app, event| match event {
            RunEvent::ExitRequested { api, .. } => {
                if close::request(app) {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => {
                notifications::stop();
                app.state::<keytap::KeyTap>().release();
                let _ = tauri::async_runtime::block_on(stop_sharing(&app.state::<Sharing>()));
                events::stop(app);
            }
            _ => {}
        });
}
