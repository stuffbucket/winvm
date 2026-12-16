use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_native_notify::{
    Activation, ActivationAction, Authorization, Availability, Delivery, NativeNotifyExt, Notice,
    Permission,
};
use tokio::sync::watch;

const POLL: Duration = Duration::from_millis(250);
const STALE: Duration = Duration::from_secs(60);
const MAX_TEXT: usize = 2000;
const MAX_ID: usize = 80;
const MARKER: &str = "permission-asked";
const PRESENCE: &str = "app.json";
const QUEUE: &str = "queue";
const RESULTS: &str = "results";
pub const OPEN_EVENT: &str = "notification-open";
pub const CHANGED_EVENT: &str = "notifications-changed";
const SETTINGS_TARGETS: [&str; 2] = ["settings/notifications", "settings/agents"];
const UPDATES_TARGET: &str = "updates";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    AgentAccess,
    Updates,
}

impl Kind {
    fn parse(name: &str) -> Option<Self> {
        match name {
            "agentAccess" => Some(Self::AgentAccess),
            "updates" => Some(Self::Updates),
            _ => None,
        }
    }

    const fn name(self) -> &'static str {
        match self {
            Self::AgentAccess => "agentAccess",
            Self::Updates => "updates",
        }
    }

    const fn setting(self) -> &'static str {
        match self {
            Self::AgentAccess => "notifications.agentAccess",
            Self::Updates => "notifications.updates",
        }
    }

    const fn default_on(self) -> bool {
        match self {
            Self::AgentAccess | Self::Updates => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Allowed,
    Denied,
    NotAsked,
    Quiet,
    Unavailable,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Status {
    state: State,
    reason: Option<String>,
}

fn state_of(p: Permission) -> State {
    match p.authorization {
        Authorization::NotDetermined => State::NotAsked,
        Authorization::Denied => State::Denied,
        Authorization::Unknown => State::Unknown,
        _ if p.quiet_reason().is_some() => State::Quiet,
        _ => State::Allowed,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Outcome {
    Shown,
    Quiet,
    Denied,
    NotAsked,
    Asking,
    Off,
    Unavailable,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Answer {
    outcome: Outcome,
    reason: Option<String>,
}

impl Answer {
    const fn plain(outcome: Outcome) -> Self {
        Self {
            outcome,
            reason: None,
        }
    }

    fn json(&self) -> Value {
        json!({ "outcome": self.outcome, "reason": self.reason })
    }
}

fn answer_of(d: Delivery) -> Answer {
    match d {
        Delivery::Shown { .. } | Delivery::Sent => Answer::plain(Outcome::Shown),
        Delivery::Quiet { .. } => Answer::plain(Outcome::Quiet),
        Delivery::Blocked {
            authorization: Authorization::NotDetermined,
        } => Answer::plain(Outcome::NotAsked),
        Delivery::Blocked { .. } => Answer::plain(Outcome::Denied),
        Delivery::Failed { reason } => Answer {
            outcome: Outcome::Failed,
            reason: Some(reason),
        },
        Delivery::Unavailable { reason } => Answer {
            outcome: Outcome::Unavailable,
            reason: Some(reason),
        },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Before {
    Post,
    Ask,
    Refuse(Outcome),
}

const fn before_posting(state: State, ask_first: bool, asked_before: bool) -> Before {
    match state {
        State::NotAsked if ask_first && !asked_before => Before::Ask,
        State::NotAsked => Before::Refuse(Outcome::NotAsked),
        State::Denied => Before::Refuse(Outcome::Denied),
        State::Quiet => Before::Refuse(Outcome::Quiet),
        State::Unavailable => Before::Refuse(Outcome::Unavailable),
        State::Allowed | State::Unknown => Before::Post,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    Settings(&'static str),
    Updates,
}

fn target_route(target: &str) -> Option<Route> {
    if target == UPDATES_TARGET {
        return Some(Route::Updates);
    }
    SETTINGS_TARGETS
        .iter()
        .find(|t| **t == target)
        .map(|t| Route::Settings(t))
}

fn route(target: Option<&str>, kind: &str) -> Option<Route> {
    let fallback = match Kind::parse(kind)? {
        Kind::AgentAccess => SETTINGS_TARGETS[1],
        Kind::Updates => UPDATES_TARGET,
    };
    target
        .and_then(target_route)
        .or_else(|| target_route(fallback))
}

#[derive(Deserialize)]
struct Queued {
    kind: String,
    title: String,
    body: String,
    target: String,
}

fn parse_queued(text: &str) -> Result<(Kind, Notice), String> {
    let q: Queued = serde_json::from_str(text).map_err(|e| format!("not a notice: {e}"))?;
    let kind = Kind::parse(&q.kind).ok_or_else(|| format!("not a kind of notice: {}", q.kind))?;
    if target_route(&q.target).is_none() {
        return Err(format!("not a target: {}", q.target));
    }
    if q.title.trim().is_empty() || q.title.len() > MAX_TEXT || q.body.len() > MAX_TEXT {
        return Err("a notice needs a title, and both texts under 2000 bytes".into());
    }
    Ok((
        kind,
        Notice {
            kind: kind.name().into(),
            title: q.title,
            body: q.body,
            sound: kind == Kind::AgentAccess,
            target: Some(q.target),
        },
    ))
}

fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

type Taken = (String, Result<(Kind, Notice), String>);

fn take(dir: &Path) -> Vec<Taken> {
    let Ok(entries) = std::fs::read_dir(dir.join(QUEUE)) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter_map(|n| n.strip_suffix(".json").map(str::to_owned))
        .filter(|id| is_id(id))
        .collect();
    names.sort();
    let mine = format!("taken-{}", std::process::id());
    names
        .into_iter()
        .filter_map(|id| {
            let queued = dir.join(QUEUE).join(format!("{id}.json"));
            let claimed = dir.join(QUEUE).join(format!("{id}.{mine}"));
            std::fs::rename(&queued, &claimed).ok()?;
            let text = std::fs::read_to_string(&claimed);
            let _ = std::fs::remove_file(&claimed);
            Some((
                id,
                text.map_err(|e| e.to_string())
                    .and_then(|t| parse_queued(&t)),
            ))
        })
        .collect()
}

fn write_atomic(file: &Path, text: &str) -> std::io::Result<()> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

fn write_answer(dir: &Path, id: &str, answer: &Answer) -> std::io::Result<()> {
    write_atomic(
        &dir.join(RESULTS).join(format!("{id}.json")),
        &answer.json().to_string(),
    )
}

fn sweep(dir: &Path, now: SystemTime) {
    for sub in [RESULTS, QUEUE] {
        let Ok(entries) = std::fs::read_dir(dir.join(sub)) else {
            continue;
        };
        for e in entries.flatten() {
            let old = e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|at| now.duration_since(at).ok())
                .is_some_and(|age| age > STALE);
            if old {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

fn notices_dir() -> Option<PathBuf> {
    crate::activity::state_home(std::env::var("WINVM_HOME").ok(), std::env::var("HOME").ok())
        .map(|s| s.join("notices"))
}

fn enabled(kind: Kind) -> bool {
    crate::settings::flag(kind.setting()).unwrap_or(kind.default_on())
}

type Asked = Option<Result<Permission, String>>;

#[derive(Default)]
pub struct Notifications {
    asking: Mutex<Option<watch::Receiver<Asked>>>,
    pending: Mutex<Option<String>>,
}

fn ask<R: Runtime>(app: &AppHandle<R>) -> watch::Receiver<Asked> {
    let state = app.state::<Notifications>();
    let mut slot = state
        .asking
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(rx) = slot.as_ref() {
        return rx.clone();
    }
    let (tx, rx) = watch::channel(None);
    *slot = Some(rx.clone());
    drop(slot);
    if let Some(dir) = notices_dir() {
        if let Err(e) = write_atomic(&dir.join(MARKER), "") {
            eprintln!("winvm: couldn't note that notifications were asked for: {e}");
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let got = app.native_notify().request_permission().await;
        let _ = tx.send(Some(got));
        *app.state::<Notifications>()
            .asking
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        let _ = app.emit(CHANGED_EVENT, ());
    });
    rx
}

async fn answered(mut rx: watch::Receiver<Asked>) -> Result<Permission, String> {
    let got = rx
        .wait_for(Option::is_some)
        .await
        .map_err(|_| "the permission request ended without an answer".to_string())?;
    got.clone()
        .unwrap_or_else(|| Err("the permission request ended without an answer".into()))
}

async fn status<R: Runtime>(app: &AppHandle<R>) -> Status {
    let notify = app.native_notify();
    if let Availability::Unavailable { reason } = notify.availability() {
        return Status {
            state: State::Unavailable,
            reason: Some(reason),
        };
    }
    match notify.permission().await {
        Ok(p) => Status {
            state: state_of(p),
            reason: None,
        },
        Err(reason) => Status {
            state: State::Unknown,
            reason: Some(reason),
        },
    }
}

async fn deliver<R: Runtime>(
    app: &AppHandle<R>,
    kind: Kind,
    notice: Notice,
    ask_first: bool,
) -> Answer {
    if !enabled(kind) {
        return Answer::plain(Outcome::Off);
    }
    let now = status(app).await;
    let asked_before = notices_dir().is_some_and(|d| d.join(MARKER).exists());
    match before_posting(now.state, ask_first, asked_before) {
        Before::Ask => {
            ask(app);
            return Answer::plain(Outcome::Asking);
        }
        Before::Refuse(outcome) => {
            return Answer {
                outcome,
                reason: now.reason,
            }
        }
        Before::Post => {}
    }
    if !enabled(kind) {
        return Answer::plain(Outcome::Off);
    }
    answer_of(app.native_notify().show(notice).await)
}

pub fn announce_update<R: Runtime>(app: &AppHandle<R>, version: &str) -> bool {
    let notice = Notice {
        kind: Kind::Updates.name().into(),
        title: format!("winvm {version} is available"),
        body: "Click to install it. winvm restarts when it's done.".into(),
        sound: false,
        target: Some(UPDATES_TARGET.into()),
    };
    tauri::async_runtime::block_on(deliver(app, Kind::Updates, notice, false)).outcome
        == Outcome::Shown
}

fn open(app: &AppHandle, activation: &Activation) {
    if activation.action == ActivationAction::Dismiss {
        return;
    }
    match route(activation.target.as_deref(), &activation.kind) {
        Some(Route::Updates) => crate::check_for_update(app.clone(), true),
        Some(Route::Settings(target)) => {
            *app.state::<Notifications>()
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(target.into());
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
            let _ = app.emit_to("main", OPEN_EVENT, ());
        }
        None => {}
    }
}

fn presence_file() -> Option<PathBuf> {
    notices_dir().map(|d| d.join(PRESENCE))
}

pub fn start(app: &AppHandle) {
    let notify = app.native_notify();
    notify.on_activated(|app, activation| open(app, &activation));
    if let Some(launched) = notify.take_launch_activation() {
        open(app, &launched);
    }
    let Some(dir) = notices_dir() else {
        eprintln!("winvm: no home folder, so CLI and MCP notices can't reach the app");
        return;
    };
    if let Err(e) = write_atomic(
        &dir.join(PRESENCE),
        &json!({ "pid": std::process::id() }).to_string(),
    ) {
        eprintln!("winvm: CLI and MCP notices can't reach the app: {e}");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            for (id, item) in take(&dir) {
                let answer = match item {
                    Ok((kind, notice)) => deliver(&app, kind, notice, true).await,
                    Err(reason) => Answer {
                        outcome: Outcome::Failed,
                        reason: Some(reason),
                    },
                };
                if let Err(e) = write_answer(&dir, &id, &answer) {
                    eprintln!("winvm: couldn't answer notice {id}: {e}");
                }
            }
            sweep(&dir, SystemTime::now());
            tokio::time::sleep(POLL).await;
        }
    });
}

pub fn stop() {
    let Some(file) = presence_file() else {
        return;
    };
    let ours = std::fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("pid").and_then(Value::as_u64))
        == Some(u64::from(std::process::id()));
    if ours {
        let _ = std::fs::remove_file(file);
    }
}

#[tauri::command]
pub async fn notifications_status(app: AppHandle) -> Status {
    status(&app).await
}

#[tauri::command]
pub async fn notifications_allow(app: AppHandle) -> Status {
    let now = status(&app).await;
    if now.state == State::Unavailable {
        return now;
    }
    if let Err(reason) = answered(ask(&app)).await {
        return Status {
            state: State::Unknown,
            reason: Some(reason),
        };
    }
    status(&app).await
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "tauri injects State by value; a command cannot take a reference to it"
)]
pub fn notifications_take_target(state: tauri::State<'_, Notifications>) -> Option<String> {
    state
        .pending
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take()
}

fn settings_url(identifier: &str) -> String {
    format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={identifier}")
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "tauri injects the AppHandle by value; a command cannot take a reference to it"
)]
pub fn notifications_open_settings(app: AppHandle) -> Result<(), String> {
    open_url(&settings_url(&app.config().identifier))
}

#[cfg(target_os = "macos")]
fn open_url(url: &str) -> Result<(), String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};
    let url = NSURL::URLWithString(&NSString::from_str(url)).ok_or("not a URL")?;
    if NSWorkspace::sharedWorkspace().openURL(&url) {
        Ok(())
    } else {
        Err("Couldn't open System Settings".into())
    }
}

#[cfg(not(target_os = "macos"))]
fn open_url(_url: &str) -> Result<(), String> {
    Err("notification settings are only on macOS".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_native_notify::{AlertStyle, QuietReason, Setting};

    fn permission(authorization: Authorization, alerts: Setting, style: AlertStyle) -> Permission {
        Permission {
            authorization,
            alerts,
            alert_style: style,
        }
    }

    #[test]
    fn each_kind_starts_the_way_the_cli_says() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/core/tests/fixtures/settings-defaults.json");
        let defaults: Value =
            serde_json::from_str(&std::fs::read_to_string(file).expect("fixture")).unwrap();
        for kind in [Kind::AgentAccess, Kind::Updates] {
            assert_eq!(
                defaults[kind.setting()].as_bool(),
                Some(kind.default_on()),
                "{}",
                kind.setting()
            );
        }
    }

    #[test]
    fn permission_states_cover_allowed_off_quiet_and_not_asked() {
        let banner = |a| permission(a, Setting::Enabled, AlertStyle::Banner);
        assert_eq!(state_of(banner(Authorization::Authorized)), State::Allowed);
        assert_eq!(state_of(banner(Authorization::Ephemeral)), State::Allowed);
        assert_eq!(state_of(banner(Authorization::Denied)), State::Denied);
        assert_eq!(
            state_of(banner(Authorization::NotDetermined)),
            State::NotAsked
        );
        assert_eq!(state_of(banner(Authorization::Provisional)), State::Quiet);
        assert_eq!(state_of(Permission::UNKNOWN), State::Unknown);
        assert_eq!(
            state_of(permission(
                Authorization::Authorized,
                Setting::Disabled,
                AlertStyle::Banner
            )),
            State::Quiet
        );
        assert_eq!(
            state_of(permission(
                Authorization::Authorized,
                Setting::Enabled,
                AlertStyle::None
            )),
            State::Quiet
        );
    }

    #[test]
    fn asks_once_on_first_need_and_never_posts_to_ask() {
        assert_eq!(before_posting(State::NotAsked, true, false), Before::Ask);
        assert_eq!(
            before_posting(State::NotAsked, true, true),
            Before::Refuse(Outcome::NotAsked)
        );
        assert_eq!(
            before_posting(State::NotAsked, false, false),
            Before::Refuse(Outcome::NotAsked)
        );
        assert_eq!(
            before_posting(State::Denied, true, false),
            Before::Refuse(Outcome::Denied)
        );
        assert_eq!(
            before_posting(State::Quiet, true, false),
            Before::Refuse(Outcome::Quiet)
        );
        assert_eq!(
            before_posting(State::Unavailable, true, false),
            Before::Refuse(Outcome::Unavailable)
        );
        assert_eq!(before_posting(State::Allowed, true, true), Before::Post);
        assert_eq!(before_posting(State::Unknown, false, false), Before::Post);
    }

    #[test]
    fn deliveries_become_answers() {
        assert_eq!(
            answer_of(Delivery::Shown { id: "a".into() }).outcome,
            Outcome::Shown
        );
        assert_eq!(
            answer_of(Delivery::Quiet {
                id: "a".into(),
                reason: QuietReason::AlertsOff
            })
            .outcome,
            Outcome::Quiet
        );
        assert_eq!(
            answer_of(Delivery::Blocked {
                authorization: Authorization::NotDetermined
            })
            .outcome,
            Outcome::NotAsked
        );
        assert_eq!(
            answer_of(Delivery::Blocked {
                authorization: Authorization::Denied
            })
            .outcome,
            Outcome::Denied
        );
        assert_eq!(
            answer_of(Delivery::Unavailable {
                reason: "dev".into()
            }),
            Answer {
                outcome: Outcome::Unavailable,
                reason: Some("dev".into())
            }
        );
        assert_eq!(
            Answer::plain(Outcome::NotAsked).json(),
            json!({ "outcome": "not-asked", "reason": null })
        );
    }

    #[test]
    fn clicks_open_the_notice_target_or_the_kind_default() {
        assert_eq!(
            route(Some("settings/notifications"), "agentAccess"),
            Some(Route::Settings("settings/notifications"))
        );
        assert_eq!(
            route(None, "agentAccess"),
            Some(Route::Settings("settings/agents"))
        );
        assert_eq!(
            route(Some("javascript:alert(1)"), "agentAccess"),
            Some(Route::Settings("settings/agents"))
        );
        assert_eq!(route(Some("updates"), "agentAccess"), Some(Route::Updates));
        assert_eq!(route(None, "updates"), Some(Route::Updates));
        assert_eq!(route(Some("settings/agents"), "other"), None);
    }

    #[test]
    fn opens_this_app_in_notification_settings() {
        assert_eq!(
            settings_url("co.stuffbucket.winvm"),
            "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=co.stuffbucket.winvm"
        );
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("winvm-notices-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(QUEUE)).expect("queue folder");
        dir
    }

    #[test]
    fn takes_complete_notices_once_and_answers_each() {
        let dir = scratch("take");
        let good = json!({
            "kind": "agentAccess",
            "title": "TEST",
            "body": "body",
            "target": "settings/agents"
        });
        std::fs::write(dir.join(QUEUE).join("1-a.json"), good.to_string()).expect("write");
        std::fs::write(dir.join(QUEUE).join("2-b.tmp"), "{").expect("write");
        std::fs::write(dir.join(QUEUE).join("3-c.json"), r#"{"kind":"nope"}"#).expect("write");
        std::fs::write(dir.join(QUEUE).join("..json"), good.to_string()).expect("write");
        let got = take(&dir);
        assert_eq!(got.len(), 2);
        let (id, first) = &got[0];
        assert_eq!(id, "1-a");
        let (kind, notice) = first.as_ref().expect("a notice");
        assert_eq!(*kind, Kind::AgentAccess);
        assert_eq!(notice.target.as_deref(), Some("settings/agents"));
        assert!(notice.sound);
        assert!(got[1].1.is_err());
        assert_eq!(take(&dir).len(), 0);
        write_answer(&dir, "1-a", &Answer::plain(Outcome::Shown)).expect("answer");
        let text = std::fs::read_to_string(dir.join(RESULTS).join("1-a.json")).expect("read");
        assert_eq!(
            serde_json::from_str::<Value>(&text).expect("json"),
            json!({ "outcome": "shown", "reason": null })
        );
        let left: Vec<_> = std::fs::read_dir(dir.join(RESULTS))
            .expect("results")
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("1-a.json")]);
        std::fs::remove_dir_all(&dir).expect("clean up");
    }

    #[test]
    fn refuses_notices_with_unknown_targets_or_oversized_text() {
        let notice = |target: &str, title: &str| {
            json!({ "kind": "agentAccess", "title": title, "body": "", "target": target })
                .to_string()
        };
        assert!(parse_queued(&notice("settings/agents", "TEST")).is_ok());
        assert!(parse_queued(&notice("https://example.com", "TEST")).is_err());
        assert!(parse_queued(&notice("settings/agents", " ")).is_err());
        assert!(parse_queued(&notice("settings/agents", &"x".repeat(MAX_TEXT + 1))).is_err());
    }

    #[test]
    fn sweeps_answers_nobody_took() {
        let dir = scratch("sweep");
        write_answer(&dir, "1-a", &Answer::plain(Outcome::Shown)).expect("answer");
        sweep(&dir, SystemTime::now());
        assert!(dir.join(RESULTS).join("1-a.json").exists());
        sweep(&dir, SystemTime::now() + STALE + Duration::from_secs(1));
        assert!(!dir.join(RESULTS).join("1-a.json").exists());
        std::fs::remove_dir_all(&dir).expect("clean up");
    }
}
