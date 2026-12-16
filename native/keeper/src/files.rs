use std::fs as stdfs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt as _, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, Metadata, OpenOptions, OpenOptionsExt as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::policy::{self, Access, Base};
use crate::sock::same_user;
use crate::PROTOCOL;

pub const SOCKET: &str = "files.sock";
const JOURNAL: &str = "files-parts.json";

const MAX_HEADER_BYTES: u64 = 64 * 1024;
const MAX_PATH_BYTES: usize = 1024;
const MAX_NAME_BYTES: usize = 255;
const MAX_CONNECTIONS: usize = 16;
const MAX_ENTRIES: usize = 10_000;
const IO_TIMEOUT: Duration = Duration::from_secs(60);
const HEADER_FIELDS: [&str; 5] = ["protocol", "op", "root", "path", "size"];

static TEMP: AtomicU64 = AtomicU64::new(0);

pub struct Context {
    home: Option<PathBuf>,
    home_parts: Vec<String>,
    instance: Option<String>,
    settings: PathBuf,
    denied: Vec<PathBuf>,
    journal: Journal,
}

pub struct Listening {
    path: PathBuf,
    busy: Arc<AtomicUsize>,
}

#[derive(Serialize, Deserialize)]
struct Part {
    root: String,
    dir: Vec<String>,
    name: String,
}

struct Journal {
    path: PathBuf,
    parts: Mutex<Vec<Part>>,
}

struct Pending<'a> {
    journal: &'a Journal,
    name: String,
}

struct Refusal {
    code: &'static str,
    error: String,
}

type Outcome<T> = Result<T, Refusal>;

fn refused(error: impl Into<String>) -> Refusal {
    Refusal {
        code: "refused",
        error: error.into(),
    }
}

fn bad(error: impl Into<String>) -> Refusal {
    Refusal {
        code: "bad-request",
        error: error.into(),
    }
}

fn failed(what: &str, e: &io::Error) -> Refusal {
    let code = match e.kind() {
        io::ErrorKind::NotFound => "not-found",
        io::ErrorKind::AlreadyExists => "exists",
        _ => "io",
    };
    Refusal {
        code,
        error: format!("{what}: {e}"),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Read,
    Write,
    List,
    Mkdir,
    Stat,
}

struct Request {
    op: Op,
    root: String,
    parts: Vec<String>,
    size: Option<u64>,
}

fn absolute_env(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn xdg(variable: &str, home: Option<&Path>, fallback: &[&str]) -> Option<PathBuf> {
    absolute_env(variable)
        .or_else(|| home.map(|h| fallback.iter().fold(h.to_path_buf(), |p, c| p.join(c))))
        .map(|p| p.join("winvm"))
}

fn state_root(dir: &Path) -> Option<PathBuf> {
    let instances = dir.parent()?.parent()?;
    if instances.file_name().is_some_and(|n| n == "instances") {
        instances.parent().map(Path::to_path_buf)
    } else {
        dir.parent().map(Path::to_path_buf)
    }
}

impl Context {
    pub fn from_env(dir: &Path, instance: &str) -> Self {
        let home = absolute_env("HOME");
        let home_parts = home
            .as_deref()
            .map(|h| {
                h.components()
                    .filter_map(|c| match c {
                        Component::Normal(n) => n.to_str().map(str::to_owned),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let config = xdg("XDG_CONFIG_HOME", home.as_deref(), &[".config"]);
        let settings = config
            .as_ref()
            .map_or_else(PathBuf::new, |c| c.join("settings.json"));
        let mut denied: Vec<PathBuf> = [
            config,
            xdg("XDG_DATA_HOME", home.as_deref(), &[".local", "share"]),
            state_root(dir),
            absolute_env("WINVM_HOME"),
            absolute_env("CLAUDE_CONFIG_DIR"),
        ]
        .into_iter()
        .flatten()
        .collect();
        denied.extend(
            [
                "XDG_CONFIG_HOME",
                "XDG_DATA_HOME",
                "XDG_STATE_HOME",
                "XDG_CACHE_HOME",
            ]
            .into_iter()
            .filter_map(absolute_env),
        );
        Self {
            home,
            home_parts,
            instance: Some(instance.to_owned()).filter(|i| policy::valid_instance(i)),
            settings,
            denied,
            journal: Journal {
                path: dir.join(JOURNAL),
                parts: Mutex::new(Vec::new()),
            },
        }
    }
}

impl Journal {
    fn save(&self, parts: &[Part]) -> io::Result<()> {
        if parts.is_empty() {
            return match stdfs::remove_file(&self.path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            };
        }
        let temp = self.path.with_extension("json.part");
        let _ = stdfs::remove_file(&temp);
        let mut file = stdfs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(&serde_json::to_vec(parts).map_err(io::Error::other)?)?;
        stdfs::rename(&temp, &self.path)
    }

    fn change(&self, edit: impl FnOnce(&mut Vec<Part>)) {
        let mut parts = self
            .parts
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        edit(&mut parts);
        if let Err(e) = self.save(&parts) {
            eprintln!("winvm-keeper: {}: {e}", self.path.display());
        }
    }

    fn add(&self, root: &str, dir: &[String], name: String) -> Pending<'_> {
        self.change(|parts| {
            parts.push(Part {
                root: root.to_owned(),
                dir: dir.to_vec(),
                name: name.clone(),
            });
        });
        Pending {
            journal: self,
            name,
        }
    }
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.journal
            .change(|parts| parts.retain(|p| p.name != self.name));
    }
}

fn temp_name(name: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    name.strip_prefix(".winvm-")
        .and_then(|rest| rest.strip_suffix(".part"))
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(pid, n)| digits(pid) && digits(n))
}

fn remove_stale(context: &Context, part: &Part, denied: &[(u64, u64)]) -> Option<()> {
    if !temp_name(&part.name) || part.dir.iter().any(|p| safe_name(p).is_err()) {
        return None;
    }
    let (root, rest) = open(context, &part.root, &part.dir, Access::Write, false, denied).ok()?;
    let dir = walk(root, &rest, false, denied).ok()?;
    let m = dir.symlink_metadata(&part.name).ok()?;
    if !m.is_file() || m.file_type().is_symlink() {
        return None;
    }
    dir.remove_file(&part.name).ok()
}

fn sweep(context: &Context) {
    let path = &context.journal.path;
    let Ok(text) = stdfs::read(path) else {
        return;
    };
    if let Ok(parts) = serde_json::from_slice::<Vec<Part>>(&text) {
        let denied = denied_ids(context);
        for part in &parts {
            let _ = remove_stale(context, part, &denied);
        }
    }
    if let Err(e) = stdfs::remove_file(path) {
        eprintln!("winvm-keeper: {}: {e}", path.display());
    }
}

impl Listening {
    pub fn bind(dir: &Path, context: Context) -> io::Result<Self> {
        let path = dir.join(SOCKET);
        match stdfs::remove_file(&path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        sweep(&context);
        let listener = UnixListener::bind(&path)?;
        stdfs::set_permissions(&path, stdfs::Permissions::from_mode(0o600))?;
        let context = Arc::new(context);
        let busy = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&busy);
        std::thread::Builder::new()
            .name("files".to_owned())
            .spawn(move || accept_loop(&listener, &context, &counter))?;
        Ok(Self { path, busy })
    }

    pub fn active(&self) -> bool {
        self.busy.load(Ordering::SeqCst) > 0
    }
}

impl Drop for Listening {
    fn drop(&mut self) {
        let _ = stdfs::remove_file(&self.path);
    }
}

struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn accept_loop(listener: &UnixListener, context: &Arc<Context>, busy: &Arc<AtomicUsize>) {
    let refusing = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        if !same_user(&stream) {
            continue;
        }
        let serving = busy.fetch_add(1, Ordering::SeqCst) < MAX_CONNECTIONS;
        let counter = if serving {
            busy
        } else {
            busy.fetch_sub(1, Ordering::SeqCst);
            if refusing.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                refusing.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            &refusing
        };
        let slot = Slot(Arc::clone(counter));
        let context = Arc::clone(context);
        let spawned = std::thread::Builder::new()
            .name("files-op".to_owned())
            .spawn(move || {
                let _slot = slot;
                if serving {
                    serve(&stream, &context);
                } else if timed(&stream) {
                    send_refusal(
                        &stream,
                        &Refusal {
                            code: "busy",
                            error: "too many file copies at once".to_owned(),
                        },
                    );
                    close(&stream, &stream);
                }
            });
        if let Err(e) = spawned {
            eprintln!("winvm-keeper: files: {e}");
        }
    }
}

fn send(stream: &UnixStream, answer: &Value) {
    let _ = (&mut &*stream).write_all(format!("{answer}\n").as_bytes());
}

fn send_refusal(stream: &UnixStream, refusal: &Refusal) {
    send(
        stream,
        &json!({ "ok": false, "code": refusal.code, "error": refusal.error }),
    );
}

fn timed(stream: &UnixStream) -> bool {
    stream.set_read_timeout(Some(IO_TIMEOUT)).is_ok()
        && stream.set_write_timeout(Some(IO_TIMEOUT)).is_ok()
}

fn close(stream: &UnixStream, reader: impl Read) {
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let _ = io::copy(&mut reader.take(MAX_HEADER_BYTES), &mut io::sink());
}

fn header(reader: &mut impl BufRead) -> Outcome<Vec<u8>> {
    let mut line = Vec::new();
    match reader.take(MAX_HEADER_BYTES).read_until(b'\n', &mut line) {
        Ok(_) if line.ends_with(b"\n") => Ok(line),
        _ => Err(bad("expected one JSON header line")),
    }
}

fn serve(stream: &UnixStream, context: &Context) {
    if !timed(stream) {
        return;
    }
    let mut reader = BufReader::new(stream);
    let outcome = header(&mut reader)
        .and_then(|line| parse_request(&line))
        .and_then(|request| run(&request, context, &mut reader, stream));
    match outcome {
        Ok(Some(answer)) => send(stream, &answer),
        Ok(None) => {}
        Err(refusal) => send_refusal(stream, &refusal),
    }
    close(stream, reader);
}

fn parse_request(line: &[u8]) -> Outcome<Request> {
    let value: Value = serde_json::from_slice(line).map_err(|e| bad(format!("bad header: {e}")))?;
    let Some(map) = value.as_object() else {
        return Err(bad("the header is a JSON object"));
    };
    if let Some(extra) = map.keys().find(|k| !HEADER_FIELDS.contains(&k.as_str())) {
        return Err(bad(format!("unknown field {extra:?}")));
    }
    if let Some(protocol) = map.get("protocol") {
        if protocol.as_u64().is_none_or(|p| p > u64::from(PROTOCOL)) {
            return Err(bad(format!(
                "protocol {protocol} is newer than this keeper's {PROTOCOL}"
            )));
        }
    }
    let op = match map.get("op").and_then(Value::as_str) {
        Some("read") => Op::Read,
        Some("write") => Op::Write,
        Some("list") => Op::List,
        Some("mkdir") => Op::Mkdir,
        Some("stat") => Op::Stat,
        _ => return Err(bad("op is one of read, write, list, mkdir, stat")),
    };
    let Some(root) = map.get("root").and_then(Value::as_str) else {
        return Err(bad("root names a folder rule"));
    };
    let Some(path) = map.get("path").and_then(Value::as_str) else {
        return Err(bad("path is a relative path inside the root"));
    };
    let size = match (op, map.get("size")) {
        (Op::Write, Some(size)) => Some(size.as_u64().ok_or_else(|| bad("size is a byte count"))?),
        (Op::Write, None) => return Err(bad("write needs size")),
        (_, None) => None,
        (_, Some(_)) => return Err(bad("only write takes size")),
    };
    let parts = relative(path)?;
    if parts.is_empty() && matches!(op, Op::Read | Op::Write) {
        return Err(bad("read and write need a file path"));
    }
    Ok(Request {
        op,
        root: root.to_owned(),
        parts,
        size,
    })
}

fn relative(path: &str) -> Outcome<Vec<String>> {
    if path.is_empty() {
        return Ok(Vec::new());
    }
    if path.len() > MAX_PATH_BYTES {
        return Err(refused("the path is too long"));
    }
    if path.starts_with('/') {
        return Err(refused("the path must be relative to the root"));
    }
    path.split('/')
        .map(|name| safe_name(name).map(str::to_owned))
        .collect()
}

fn safe_name(name: &str) -> Outcome<&str> {
    let why = if name.is_empty() {
        "an empty name"
    } else if name == "." || name == ".." {
        "a . or .. part"
    } else if name.starts_with('.') {
        "a hidden name"
    } else if name.len() > MAX_NAME_BYTES {
        "a name longer than 255 bytes"
    } else if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '\\' | ':'))
    {
        "a control character, \\ or :"
    } else {
        return Ok(name);
    };
    Err(refused(format!("{name:?}: the path has {why}")))
}

fn identity(m: &Metadata) -> (u64, u64) {
    (m.dev(), m.ino())
}

fn denied_ids(context: &Context) -> Vec<(u64, u64)> {
    context
        .denied
        .iter()
        .filter_map(|p| stdfs::metadata(p).ok())
        .map(|m| (m.dev(), m.ino()))
        .collect()
}

fn check_dir(dir: &Dir, name: &str, denied: &[(u64, u64)]) -> Outcome<()> {
    let m = dir.dir_metadata().map_err(|e| failed(name, &e))?;
    if denied.contains(&identity(&m)) {
        return Err(refused(format!(
            "{name}: winvm's own state and settings are off-limits"
        )));
    }
    Ok(())
}

fn exact_name(dir: &Dir, name: &str) -> Outcome<()> {
    let entries = dir.entries().map_err(|e| failed(name, &e))?;
    for entry in entries {
        if entry.map_err(|e| failed(name, &e))?.file_name() == name {
            return Ok(());
        }
    }
    Err(refused(format!(
        "{name}: a name that differs only in case or accents is already there"
    )))
}

fn step(dir: &Dir, name: &str, create: bool, denied: &[(u64, u64)]) -> Outcome<Dir> {
    if create {
        match dir.create_dir(name) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => exact_name(dir, name)?,
            Err(e) => return Err(failed(name, &e)),
        }
    }
    if let Ok(m) = dir.symlink_metadata(name) {
        if m.is_symlink() {
            return Err(refused(format!("{name}: symbolic links are not followed")));
        }
    }
    let next = dir.open_dir_nofollow(name).map_err(|e| failed(name, &e))?;
    check_dir(&next, name, denied)?;
    Ok(next)
}

fn walk(dir: Dir, parts: &[String], create: bool, denied: &[(u64, u64)]) -> Outcome<Dir> {
    let mut dir = dir;
    for name in parts {
        dir = step(&dir, name, create, denied)?;
    }
    Ok(dir)
}

fn open(
    context: &Context,
    root: &str,
    parts: &[String],
    access: Access,
    create: bool,
    denied: &[(u64, u64)],
) -> Outcome<(Dir, Vec<String>)> {
    let (Some(home), Some(instance)) = (&context.home, &context.instance) else {
        return Err(refused("this keeper has no home folder or instance name"));
    };
    let rules = policy::load(&context.settings, &context.home_parts, instance).map_err(|e| {
        refused(format!(
            "{e}; agents can't reach any Mac folder until it's fixed"
        ))
    })?;
    let resolved = policy::resolve(&rules, root, parts, access).map_err(refused)?;
    let base = match resolved.base {
        Base::Home => home.as_path(),
        Base::Volumes => Path::new("/Volumes"),
    };
    let base = Dir::open_ambient_dir(base, cap_std::ambient_authority())
        .map_err(|e| failed(&base.display().to_string(), &e))?;
    check_dir(&base, "the base folder", denied)?;
    let root = walk(
        base,
        resolved.root,
        create && resolved.rule.layer == policy::Layer::BuiltIn,
        denied,
    )?;
    Ok((root, resolved.rest))
}

fn open_root(
    context: &Context,
    request: &Request,
    denied: &[(u64, u64)],
) -> Outcome<(Dir, Vec<String>)> {
    let access = match request.op {
        Op::Read | Op::List | Op::Stat => Access::Read,
        Op::Write | Op::Mkdir => Access::Write,
    };
    open(context, &request.root, &request.parts, access, true, denied)
}

fn split(parts: &[String]) -> (&[String], &str) {
    match parts.split_last() {
        Some((leaf, parents)) => (parents, leaf.as_str()),
        None => (&[], ""),
    }
}

fn kind(m: &Metadata) -> &'static str {
    let t = m.file_type();
    if t.is_symlink() {
        "symlink"
    } else if t.is_dir() {
        "dir"
    } else if t.is_file() {
        "file"
    } else {
        "other"
    }
}

fn plain_file(m: &Metadata, name: &str, denied: &[(u64, u64)]) -> Outcome<()> {
    if !m.is_file() || m.file_type().is_symlink() {
        return Err(refused(format!("{name}: not a regular file ({})", kind(m))));
    }
    if m.nlink() > 1 {
        return Err(refused(format!("{name}: has {} hard links", m.nlink())));
    }
    if denied.contains(&identity(m)) {
        return Err(refused(format!("{name}: off-limits")));
    }
    Ok(())
}

fn run(
    request: &Request,
    context: &Context,
    body: &mut impl Read,
    stream: &UnixStream,
) -> Outcome<Option<Value>> {
    let denied = denied_ids(context);
    let (root, rest) = open_root(context, request, &denied)?;
    match request.op {
        Op::Read => read(&root, &rest, &denied, stream).map(|()| None),
        Op::Write => write(&root, &rest, request, context, &denied, body, stream).map(Some),
        Op::List => list(&walk(root, &rest, false, &denied)?).map(Some),
        Op::Mkdir => walk(root, &rest, true, &denied).map(|_| Some(json!({ "ok": true }))),
        Op::Stat => stat(&root, &rest, &denied).map(Some),
    }
}

fn read(root: &Dir, rest: &[String], denied: &[(u64, u64)], stream: &UnixStream) -> Outcome<()> {
    let (parents, leaf) = split(rest);
    let dir = walk(
        root.try_clone().map_err(|e| failed(leaf, &e))?,
        parents,
        false,
        denied,
    )?;
    let before = dir.symlink_metadata(leaf).map_err(|e| failed(leaf, &e))?;
    plain_file(&before, leaf, denied)?;
    let mut options = OpenOptions::new();
    options
        .read(true)
        .follow(FollowSymlinks::No)
        .custom_flags(libc::O_NONBLOCK);
    let mut file = dir
        .open_with(leaf, &options)
        .map_err(|e| failed(leaf, &e))?;
    let after = file.metadata().map_err(|e| failed(leaf, &e))?;
    plain_file(&after, leaf, denied)?;
    if identity(&after) != identity(&before) {
        return Err(refused(format!(
            "{leaf}: changed while it was being opened"
        )));
    }
    let size = after.len();
    send(stream, &json!({ "ok": true, "size": size }));
    let sent = io::copy(&mut (&mut file).take(size), &mut &*stream);
    if sent.is_ok_and(|n| n == size) {
        send(stream, &json!({ "ok": true }));
    } else {
        let _ = stream.shutdown(std::net::Shutdown::Both);
    }
    Ok(())
}

fn existing_target(dir: &Dir, leaf: &str, denied: &[(u64, u64)]) -> Outcome<()> {
    match dir.symlink_metadata(leaf) {
        Ok(m) => {
            plain_file(&m, leaf, denied)?;
            exact_name(dir, leaf)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(failed(leaf, &e)),
    }
}

fn write(
    root: &Dir,
    rest: &[String],
    request: &Request,
    context: &Context,
    denied: &[(u64, u64)],
    body: &mut impl Read,
    stream: &UnixStream,
) -> Outcome<Value> {
    let (parents, leaf) = split(rest);
    let dir = walk(
        root.try_clone().map_err(|e| failed(leaf, &e))?,
        parents,
        true,
        denied,
    )?;
    existing_target(&dir, leaf, denied)?;
    let temp = format!(
        ".winvm-{}-{}.part",
        std::process::id(),
        TEMP.fetch_add(1, Ordering::SeqCst)
    );
    let size = request.size.unwrap_or(0);
    let _pending = context
        .journal
        .add(&request.root, split(&request.parts).0, temp.clone());
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    let mut file = dir
        .open_with(&temp, &options)
        .map_err(|e| failed(leaf, &e))?;
    let finished = receive(&mut file, size, body, stream)
        .and_then(|()| existing_target(&dir, leaf, denied))
        .and_then(|()| dir.rename(&temp, &dir, leaf).map_err(|e| failed(leaf, &e)));
    if finished.is_err() {
        let _ = dir.remove_file(&temp);
    }
    finished.map(|()| json!({ "ok": true, "size": size }))
}

fn receive(file: &mut File, size: u64, body: &mut impl Read, stream: &UnixStream) -> Outcome<()> {
    send(stream, &json!({ "ok": true, "ready": true }));
    let got = io::copy(&mut body.by_ref().take(size), file).map_err(|e| failed("receiving", &e))?;
    if got != size {
        return Err(bad(format!("the body ended after {got} of {size} bytes")));
    }
    file.sync_all().map_err(|e| failed("saving", &e))
}

fn list(dir: &Dir) -> Outcome<Value> {
    let mut entries = Vec::new();
    let mut truncated = false;
    for entry in dir.entries().map_err(|e| failed("listing", &e))? {
        let entry = entry.map_err(|e| failed("listing", &e))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        let Ok(m) = dir.symlink_metadata(&name) else {
            continue;
        };
        let size = if m.is_file() { m.len() } else { 0 };
        entries.push(json!({ "name": name, "kind": kind(&m), "size": size, "links": m.nlink() }));
    }
    entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(json!({ "ok": true, "entries": entries, "truncated": truncated }))
}

fn stat(root: &Dir, rest: &[String], denied: &[(u64, u64)]) -> Outcome<Value> {
    let (parents, leaf) = split(rest);
    if leaf.is_empty() {
        return Ok(json!({ "ok": true, "kind": "dir", "size": 0 }));
    }
    let dir = walk(
        root.try_clone().map_err(|e| failed(leaf, &e))?,
        parents,
        false,
        denied,
    )?;
    let m = dir.symlink_metadata(leaf).map_err(|e| failed(leaf, &e))?;
    let size = if m.is_file() { m.len() } else { 0 };
    Ok(json!({ "ok": true, "kind": kind(&m), "size": size, "links": m.nlink() }))
}
