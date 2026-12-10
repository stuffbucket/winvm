use crate::sidecar::{self, SidecarFailure};
use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::fmt::Write as FmtWrite;
use std::fs::{create_dir_all, metadata, remove_file, File, OpenOptions};
use std::io::{ErrorKind, Read, Write as IoWrite};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout, Instant};

const MICROSOFT_PAGE: &str = "https://www.microsoft.com/en-us/software-download/windows11arm64";
const HIDDEN_LABEL: &str = "windows-media-hidden";
const LINK_TIMEOUT: Duration = Duration::from_secs(150);
const DOWNLOAD_IDLE: Duration = Duration::from_secs(60);
const DOWNLOAD_POLL: Duration = Duration::from_millis(250);
const UI_PROGRESS_BYTES: u64 = 32 * 1024 * 1024;
const LOG_PROGRESS_BYTES: u64 = 256 * 1024 * 1024;
const REQUEST_SECONDS: u64 = 30;
const CURL: &str = "/usr/bin/curl";
const HTTP_MARKER: &str = "WINVM_HTTP:";
const DOWNLOAD_HOSTS: &[&str] = &[
    "software.download.prss.microsoft.com",
    "software-download.microsoft.com",
];

type HiddenResultSender = Arc<Mutex<Option<oneshot::Sender<Result<Url, String>>>>>;

const AUTOMATION: &str = r"(() => {
  const waitFor = async (find, name) => {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const found = find();
      if (found) return found;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('timed out waiting for ' + name);
  };
  const readyButton = selector => {
    const button = document.querySelector(selector);
    return button && !button.disabled ? button : null;
  };
  const choose = (select, value) => {
    select.value = value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const stage = name => { document.title = 'WINVM_STAGE:' + name; };
  const run = async () => {
    stage('edition');
    const edition = await waitFor(() => document.querySelector('#product-edition'), 'Windows edition');
    const arm = [...edition.options].find(option => option.value === '3816');
    if (!arm) throw new Error('ARM64 edition is unavailable');
    choose(edition, arm.value);
    (await waitFor(() => readyButton('#submit-product-edition'), 'edition confirmation')).click();
    stage('language');
    const language = await waitFor(
      () => {
        const select = document.querySelector('#product-languages');
        return select && select.options.length > 1 ? select : null;
      },
      'Windows languages'
    );
    const english = [...language.options].find(option => option.textContent.trim() === 'English (United States)');
    if (!english) throw new Error('English (United States) is unavailable');
    choose(language, english.value);
    (await waitFor(() => readyButton('#submit-sku'), 'language confirmation')).click();
    stage('link');
    const link = await waitFor(
      () => [...document.querySelectorAll('a')].find(anchor => /\.iso(?:\?|$)/i.test(anchor.href)),
      'Windows download link'
    );
    link.click();
  };
  run().catch(error => { document.title = 'WINVM_ERROR:' + error.message; });
})();";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MediaState {
    #[default]
    Idle,
    Ready {
        path: PathBuf,
    },
}

#[derive(Clone, Debug, Deserialize)]
struct ManagedPaths {
    partial: PathBuf,
    ready: PathBuf,
    lock: PathBuf,
    log: PathBuf,
}

#[derive(Debug, Deserialize)]
struct StatusResult {
    paths: ManagedPaths,
    ready: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum FinishResult {
    Ready { path: PathBuf },
    Failed { reason: String, message: String },
}

fn finish_failure(stdout: &str) -> Option<(String, String)> {
    match serde_json::from_str::<FinishResult>(stdout) {
        Ok(FinishResult::Failed { reason, message }) => Some((reason, message)),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DownloadProgress {
    Contacting,
    Downloading { received: u64, total: Option<u64> },
    Checking,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BuildProgress {
    Checking,
    Preparing,
    CreatingDisk,
    Installing,
    Finishing,
}

impl BuildProgress {
    fn from_line(line: &str) -> Option<Self> {
        if line.contains("checking the Windows installer") {
            Some(Self::Checking)
        } else if line.contains("preparing Windows drivers and tools") {
            Some(Self::Preparing)
        } else if line.contains("creating the Windows disk") {
            Some(Self::CreatingDisk)
        } else if line.contains("installing Windows") {
            Some(Self::Installing)
        } else if line.contains("Windows is installed") || line.contains("provisioning finished") {
            Some(Self::Finishing)
        } else {
            None
        }
    }
}

struct Lease {
    lock: File,
    partial: PathBuf,
}

impl Lease {
    fn release(self) {
        let _ = self.lock.unlock();
    }

    fn cleanup(self) -> Result<(), String> {
        let result = match remove_file(&self.partial) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!(
                "the partial Windows download could not be removed: {error}"
            )),
        };
        self.release();
        result
    }
}

struct PartialDownload {
    path: PathBuf,
    keep: bool,
}

impl PartialDownload {
    fn new(path: PathBuf) -> Self {
        Self { path, keep: false }
    }

    fn keep(&mut self) {
        self.keep = true;
    }
}

impl Drop for PartialDownload {
    fn drop(&mut self) {
        if !self.keep {
            let _ = remove_file(&self.path);
        }
    }
}

struct SetupLog(File);

impl SetupLog {
    fn open(path: &Path, operation: &str) -> Result<Self, String> {
        let parent = path
            .parent()
            .ok_or_else(|| "the setup log has no parent folder".to_owned())?;
        create_dir_all(parent).map_err(|error| error.to_string())?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| error.to_string())?;
        let mut log = Self(file);
        log.line(&format!("--- {operation} ---"));
        Ok(log)
    }

    fn line(&mut self, message: &str) {
        let seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| duration.as_secs());
        let _ = writeln!(self.0, "{seconds} {message}");
        let _ = self.0.flush();
    }
}

struct CurlOutput {
    body: String,
    status: u16,
    stderr: String,
}

struct CurlDownload {
    child: Child,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
}

impl CurlDownload {
    fn try_finish(&mut self) -> Result<Option<CurlOutput>, String> {
        let Some(status) = self.child.try_wait().map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        Ok(Some(self.finish(status)?))
    }

    fn finish(&mut self, status: ExitStatus) -> Result<CurlOutput, String> {
        let mut stdout = String::new();
        let mut stderr = String::new();
        if let Some(mut pipe) = self.stdout.take() {
            pipe.read_to_string(&mut stdout)
                .map_err(|error| error.to_string())?;
        }
        if let Some(mut pipe) = self.stderr.take() {
            pipe.read_to_string(&mut stderr)
                .map_err(|error| error.to_string())?;
        }
        let (body, http) = split_http(&stdout)?;
        if !status.success() {
            return Err(if stderr.trim().is_empty() {
                "curl could not complete the request".to_owned()
            } else {
                stderr.trim().to_owned()
            });
        }
        Ok(CurlOutput {
            body: body.to_owned(),
            status: http,
            stderr,
        })
    }
}

impl Drop for CurlDownload {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn rejected(operation: &str, message: impl Into<String>) -> Box<SidecarFailure> {
    Box::new(SidecarFailure::rejected(operation, message.into()))
}

fn rejected_with_detail(
    operation: &str,
    detail: &str,
    message: impl Into<String>,
) -> Box<SidecarFailure> {
    let mut failure = SidecarFailure::rejected(operation, message.into());
    failure.detail = Some(detail.to_owned());
    Box::new(failure)
}

async fn media_json<T: DeserializeOwned>(
    app: &tauri::AppHandle,
    action: &str,
) -> Result<T, Box<SidecarFailure>> {
    let args = ["media".to_owned(), action.to_owned()];
    let output = sidecar::run_sidecar(app, &args, Some(sidecar::CONNECT_TIMEOUT)).await?;
    serde_json::from_str(&output.stdout).map_err(|error| {
        rejected(
            &format!("media {action}"),
            format!("winvm returned invalid media state: {error}"),
        )
    })
}

fn acquire(paths: &ManagedPaths) -> Result<Lease, String> {
    for path in [&paths.partial, &paths.ready, &paths.lock, &paths.log] {
        if !path.is_absolute() {
            return Err("winvm did not return absolute media paths".to_owned());
        }
    }
    let parent = paths
        .lock
        .parent()
        .ok_or_else(|| "the Windows media lock has no parent folder".to_owned())?;
    create_dir_all(parent).map_err(|error| error.to_string())?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&paths.lock)
        .map_err(|error| error.to_string())?;
    lock.try_lock()
        .map_err(|_| "another Windows download is active".to_owned())?;
    match remove_file(&paths.partial) {
        Ok(()) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    Ok(Lease {
        lock,
        partial: paths.partial.clone(),
    })
}

fn microsoft_host(host: &str) -> bool {
    host == "microsoft.com" || host.ends_with(".microsoft.com")
}

fn allows_navigation(url: &tauri::Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(microsoft_host)
}

fn official_download(url: &Url) -> bool {
    url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|host| DOWNLOAD_HOSTS.contains(&host))
        && url.path().to_ascii_lowercase().ends_with(".iso")
}

fn send_hidden(sender: &HiddenResultSender, result: Result<Url, String>) {
    if let Some(sender) = sender.lock().ok().and_then(|mut slot| slot.take()) {
        let _ = sender.send(result);
    }
}

async fn microsoft_url(
    app: &tauri::AppHandle,
    log: &mut SetupLog,
) -> Result<Url, Box<SidecarFailure>> {
    if let Some(old) = app.get_webview_window(HIDDEN_LABEL) {
        let _ = old.close();
    }
    let start = tauri::Url::parse(MICROSOFT_PAGE)
        .map_err(|error| rejected("media download", error.to_string()))?;
    let (tx, rx) = oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(tx)));
    let download_sender = Arc::clone(&sender);
    let title_sender = Arc::clone(&sender);
    let window = WebviewWindowBuilder::new(app, HIDDEN_LABEL, WebviewUrl::External(start))
        .title("Windows download")
        .visible(false)
        .incognito(true)
        .initialization_script(AUTOMATION)
        .on_navigation(allows_navigation)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_document_title_changed(move |_window, title| {
            if let Some(message) = title.strip_prefix("WINVM_ERROR:") {
                send_hidden(&title_sender, Err(message.to_owned()));
            }
        })
        .on_download(move |_webview, event| {
            if let DownloadEvent::Requested { url, .. } = event {
                match Url::parse(url.as_str()) {
                    Ok(url) if official_download(&url) => {
                        send_hidden(&download_sender, Ok(url));
                    }
                    _ => send_hidden(
                        &download_sender,
                        Err("Microsoft returned an unexpected download link".to_owned()),
                    ),
                }
            }
            false
        })
        .build()
        .map_err(|error| rejected("media download", error.to_string()))?;
    log.line("hidden Microsoft download page started");
    let result = timeout(LINK_TIMEOUT, rx).await;
    let _ = window.close();
    match result {
        Ok(Ok(Ok(url))) => Ok(url),
        Ok(Ok(Err(message))) => {
            log.line(&format!("hidden Microsoft page failed: {message}"));
            Err(rejected_with_detail(
                "media download",
                "microsoft-page",
                "Microsoft's download page changed. Use the fallback link or a copy already on this Mac.",
            ))
        }
        Ok(Err(_)) => Err(rejected_with_detail(
            "media download",
            "microsoft-page",
            "Microsoft's hidden download page closed unexpectedly",
        )),
        Err(_) => Err(rejected_with_detail(
            "media download",
            "microsoft-link-timeout",
            "Microsoft's download page did not produce a link in time",
        )),
    }
}

fn config_value(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn curl_config(url: &Url, head: bool, output: Option<&Path>) -> String {
    let mut config = format!(
        "silent\nshow-error\nfail\nproto = \"=https\"\nconnect-timeout = {REQUEST_SECONDS}\nmax-time = {REQUEST_SECONDS}\nurl = {}\nwrite-out = \"\\n{HTTP_MARKER}%{{http_code}}\\n\"\n",
        config_value(url.as_str())
    );
    if head {
        config.push_str("head\n");
    }
    if let Some(path) = output {
        let _ = writeln!(
            config,
            "output = {}",
            config_value(&path.display().to_string())
        );
        config.push_str("max-time = 0\n");
    }
    config
}

fn split_http(output: &str) -> Result<(&str, u16), String> {
    let marker = output
        .rfind(HTTP_MARKER)
        .ok_or_else(|| "curl did not report an HTTP status".to_owned())?;
    let body = output[..marker].trim_end_matches(['\r', '\n']);
    let status = output[marker + HTTP_MARKER.len()..]
        .trim()
        .parse::<u16>()
        .map_err(|error| error.to_string())?;
    Ok((body, status))
}

fn spawn_curl(config: &str) -> Result<CurlDownload, String> {
    let mut child = Command::new(CURL)
        .args(["--config", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "curl has no configuration input".to_owned())?;
    stdin
        .write_all(config.as_bytes())
        .map_err(|error| error.to_string())?;
    drop(stdin);
    Ok(CurlDownload {
        stdout: child.stdout.take(),
        stderr: child.stderr.take(),
        child,
    })
}

async fn curl_text(url: Url, head: bool) -> Result<CurlOutput, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = curl_config(&url, head, None);
        let mut curl = spawn_curl(&config)?;
        loop {
            if let Some(output) = curl.try_finish()? {
                return Ok(output);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn content_length(headers: &str) -> Option<u64> {
    headers.lines().rev().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("content-length")
            .then(|| value.trim().parse::<u64>().ok())
            .flatten()
    })
}

async fn download(
    url: Url,
    path: &Path,
    progress: &Channel<DownloadProgress>,
    log: &mut SetupLog,
) -> Result<(), Box<SidecarFailure>> {
    if !official_download(&url) {
        return Err(rejected(
            "media download",
            "Microsoft returned an unexpected Windows download",
        ));
    }
    let head = curl_text(url.clone(), true)
        .await
        .map_err(|error| rejected("media download", error))?;
    if !(200..300).contains(&head.status) {
        return Err(rejected(
            "media download",
            format!("Microsoft's Windows download answered {}", head.status),
        ));
    }
    let total = content_length(&head.body);
    let config = curl_config(&url, false, Some(path));
    let mut curl = spawn_curl(&config).map_err(|error| rejected("media download", error))?;
    let mut partial = PartialDownload::new(path.to_owned());
    let mut received = 0_u64;
    let mut ui_reported = 0_u64;
    let mut log_reported = 0_u64;
    let mut changed = Instant::now();
    loop {
        if let Some(result) = curl
            .try_finish()
            .map_err(|error| rejected("media download", error))?
        {
            if !result.stderr.trim().is_empty() {
                log.line(&format!("download: {}", result.stderr.trim()));
            }
            if !(200..300).contains(&result.status) {
                return Err(rejected(
                    "media download",
                    format!("Microsoft's Windows download answered {}", result.status),
                ));
            }
            break;
        }
        let size = metadata(path).map_or(0, |entry| entry.len());
        if size > received {
            received = size;
            changed = Instant::now();
            if received.saturating_sub(ui_reported) >= UI_PROGRESS_BYTES {
                let _ = progress.send(DownloadProgress::Downloading { received, total });
                ui_reported = received;
            }
            if received.saturating_sub(log_reported) >= LOG_PROGRESS_BYTES {
                log.line(&format!(
                    "download: {received} of {} bytes",
                    total.unwrap_or(0)
                ));
                log_reported = received;
            }
        } else if changed.elapsed() >= DOWNLOAD_IDLE {
            return Err(rejected_with_detail(
                "media download",
                "download-stalled",
                "The Windows download stopped making progress",
            ));
        }
        sleep(DOWNLOAD_POLL).await;
    }
    received = metadata(path).map_or(received, |entry| entry.len());
    if total.is_some_and(|expected| expected != received) {
        return Err(rejected(
            "media download",
            "The Windows download ended before it was complete",
        ));
    }
    let _ = progress.send(DownloadProgress::Downloading { received, total });
    log.line(&format!("download: complete ({received} bytes)"));
    partial.keep();
    Ok(())
}

#[tauri::command]
pub async fn windows_media_state(app: tauri::AppHandle) -> Result<MediaState, Box<SidecarFailure>> {
    let status: StatusResult = media_json(&app, "status").await?;
    Ok(if status.ready {
        MediaState::Ready {
            path: status.paths.ready,
        }
    } else {
        MediaState::Idle
    })
}

#[tauri::command]
pub async fn windows_media_download(
    app: tauri::AppHandle,
    progress: Channel<DownloadProgress>,
) -> Result<PathBuf, Box<SidecarFailure>> {
    let status: StatusResult = media_json(&app, "status").await?;
    let lease = acquire(&status.paths).map_err(|message| rejected("media download", message))?;
    let mut log = SetupLog::open(&status.paths.log, "Windows download")
        .map_err(|message| rejected("media download", message))?;
    let _ = progress.send(DownloadProgress::Contacting);
    log.line("requesting Windows 11 ARM64, English (United States)");
    let result = async {
        let url = microsoft_url(&app, &mut log).await?;
        log.line(&format!(
            "download link: host={} file={}",
            url.host_str().unwrap_or("none"),
            url.path_segments()
                .and_then(Iterator::last)
                .unwrap_or("unknown")
        ));
        download(url, &status.paths.partial, &progress, &mut log).await?;
        let _ = progress.send(DownloadProgress::Checking);
        log.line("validating downloaded installer");
        let args = ["media".to_owned(), "finish".to_owned()];
        match sidecar::run_sidecar(&app, &args, Some(sidecar::CONNECT_TIMEOUT)).await {
            Ok(output) => {
                for line in output.stdout.lines().chain(output.stderr.lines()) {
                    log.line(line);
                }
                let finish: FinishResult =
                    serde_json::from_str(&output.stdout).map_err(|error| {
                        rejected(
                            "media finish",
                            format!("invalid validation result: {error}"),
                        )
                    })?;
                match finish {
                    FinishResult::Ready { path } => Ok(path),
                    FinishResult::Failed { reason, message } => {
                        log.line(&format!("validation failed: {reason}: {message}"));
                        Err(rejected("media finish", message))
                    }
                }
            }
            Err(error) => {
                for line in error.stdout.lines().chain(error.stderr.lines()) {
                    log.line(line);
                }
                match finish_failure(&error.stdout) {
                    Some((reason, message)) => {
                        log.line(&format!("validation failed: {reason}: {message}"));
                        Err(rejected("media finish", message))
                    }
                    None => Err(error),
                }
            }
        }
    }
    .await;
    match result {
        Ok(path) => {
            log.line("Windows download is ready");
            lease.release();
            Ok(path)
        }
        Err(error) => {
            log.line(&format!("Windows download failed: {}", error.message));
            match lease.cleanup() {
                Ok(()) => Err(error),
                Err(message) => Err(rejected("media download", message)),
            }
        }
    }
}

#[tauri::command]
pub async fn windows_setup_log(app: tauri::AppHandle) -> Result<PathBuf, Box<SidecarFailure>> {
    let status: StatusResult = media_json(&app, "status").await?;
    Ok(status.paths.log)
}

#[tauri::command]
pub fn windows_iso_folder() -> Result<String, String> {
    let home = std::env::var("HOME").map_err(|error| error.to_string())?;
    for name in ["isos", "vm", "Downloads"] {
        let candidate = Path::new(&home).join(name);
        if candidate.is_dir() {
            return Ok(candidate.display().to_string());
        }
    }
    Ok(home)
}

#[tauri::command]
pub async fn windows_image_build(
    app: tauri::AppHandle,
    iso: String,
    progress: Channel<BuildProgress>,
) -> Result<sidecar::Output, Box<SidecarFailure>> {
    let status: StatusResult = media_json(&app, "status").await?;
    let mut log = SetupLog::open(&status.paths.log, "Windows installation")
        .map_err(|message| rejected("build", message))?;
    let args = ["build".to_owned(), "--iso".to_owned(), iso];
    let mut last = None;
    let result = sidecar::run_sidecar_stream(&app, &args, |line| {
        log.line(line);
        let Some(next) = BuildProgress::from_line(line) else {
            return;
        };
        if last == Some(next) {
            return;
        }
        last = Some(next);
        let _ = progress.send(next);
    })
    .await;
    log.line(if result.is_ok() {
        "Windows installation command completed"
    } else {
        "Windows installation command failed"
    });
    result
}

#[cfg(test)]
mod tests {
    use super::{
        allows_navigation, finish_failure, official_download, rejected_with_detail, BuildProgress,
        DownloadProgress, AUTOMATION, MICROSOFT_PAGE,
    };
    use reqwest::Url;

    #[test]
    fn hidden_page_stays_on_microsoft_and_has_fixed_choices() {
        for allowed in [
            MICROSOFT_PAGE,
            "https://software.download.prss.microsoft.com/a.iso",
        ] {
            let url = tauri::Url::parse(allowed).expect(allowed);
            assert!(allows_navigation(&url));
        }
        for refused in [
            "http://www.microsoft.com/windows",
            "https://microsoft.com.example.test/windows",
            "tauri://localhost/index.html",
        ] {
            let url = tauri::Url::parse(refused).expect(refused);
            assert!(!allows_navigation(&url));
        }
        assert!(AUTOMATION.contains("option.value === '3816'"));
        assert!(AUTOMATION.contains("English (United States)"));
        assert!(AUTOMATION.contains("button && !button.disabled"));
        assert!(AUTOMATION.contains("WINVM_STAGE:"));
        assert!(AUTOMATION.contains("link.click()"));
    }

    #[test]
    fn download_failures_carry_machine_readable_reasons() {
        let failure = rejected_with_detail(
            "media download",
            "microsoft-link-timeout",
            "display copy may change",
        );
        assert_eq!(failure.detail.as_deref(), Some("microsoft-link-timeout"));
    }

    #[test]
    fn failed_media_validation_survives_the_nonzero_sidecar_exit() {
        let output = r#"{"kind":"failed","reason":"wrong-architecture","message":"The downloaded ISO is not Windows ARM64 media."}"#;
        assert_eq!(
            finish_failure(output),
            Some((
                "wrong-architecture".to_owned(),
                "The downloaded ISO is not Windows ARM64 media.".to_owned()
            ))
        );
        assert_eq!(finish_failure("not json"), None);
    }

    #[test]
    fn download_hosts_are_exact_and_https() {
        for allowed in [
            "https://software.download.prss.microsoft.com/a/Windows.iso",
            "https://software-download.microsoft.com/Windows.ISO?token=secret",
        ] {
            assert!(official_download(&Url::parse(allowed).expect(allowed)));
        }
        for refused in [
            "http://software.download.prss.microsoft.com/a/Windows.iso",
            "https://software.download.prss.microsoft.com.example.test/Windows.iso",
            "https://software.download.prss.microsoft.com/a/readme.txt",
        ] {
            assert!(!official_download(&Url::parse(refused).expect(refused)));
        }
    }

    #[test]
    fn build_output_maps_to_human_progress_stages() {
        for (line, stage) in [
            ("checking the Windows installer", BuildProgress::Checking),
            (
                "preparing Windows drivers and tools",
                BuildProgress::Preparing,
            ),
            ("creating the Windows disk", BuildProgress::CreatingDisk),
            (
                "installing Windows (unattended, ~20 min)",
                BuildProgress::Installing,
            ),
            (
                "Windows is installed; finishing setup",
                BuildProgress::Finishing,
            ),
        ] {
            assert_eq!(BuildProgress::from_line(line), Some(stage));
        }
        assert_eq!(BuildProgress::from_line("qemu details"), None);
    }

    #[test]
    fn download_progress_contains_no_url_or_session() {
        let progress = DownloadProgress::Downloading {
            received: 25,
            total: Some(100),
        };
        assert_eq!(
            serde_json::to_string(&progress).unwrap(),
            r#"{"kind":"downloading","received":25,"total":100}"#
        );
    }
}
