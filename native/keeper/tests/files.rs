use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

static NEXT: AtomicU32 = AtomicU32::new(0);

struct Broker {
    base: PathBuf,
    keeper: Child,
}

impl Broker {
    fn start(settings: Option<&Value>) -> Self {
        Self::start_with(settings, |_| {})
    }

    fn start_with(settings: Option<&Value>, prepare: impl FnOnce(&Path)) -> Self {
        let base = PathBuf::from(format!(
            "/private/tmp/wkf-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&base);
        let broker_dir = base.join("home/winvm-state/instances/vm1/keeper");
        fs::create_dir_all(&broker_dir).expect("create the keeper directory");
        fs::create_dir_all(base.join("outside")).expect("create outside");
        fs::write(base.join("outside/secret.txt"), "secret").expect("write the secret");
        fs::write(
            broker_dir.join("spec.json"),
            json!({ "instance": "vm1", "lingerMs": 120_000 }).to_string(),
        )
        .expect("write spec.json");
        if let Some(settings) = settings {
            let config = base.join("home/.config/winvm");
            fs::create_dir_all(&config).expect("create the config directory");
            fs::write(config.join("settings.json"), settings.to_string()).expect("write settings");
        }
        prepare(&base);
        let keeper = Command::new(env!("CARGO_BIN_EXE_winvm-keeper"))
            .args(["run", "--dir"])
            .arg(&broker_dir)
            .args(["--budget-ms", "10000"])
            .env("HOME", base.join("home"))
            .env("WINVM_HOME", base.join("home/winvm-state"))
            .env_remove("XDG_CONFIG_HOME")
            .env_remove("XDG_DATA_HOME")
            .env_remove("XDG_STATE_HOME")
            .env_remove("XDG_CACHE_HOME")
            .env_remove("CLAUDE_CONFIG_DIR")
            .stdout(fs::File::create(base.join("keeper.log")).expect("keeper.log"))
            .stderr(fs::File::create(base.join("keeper.err")).expect("keeper.err"))
            .spawn()
            .expect("spawn the keeper");
        let broker = Self { base, keeper };
        let deadline = Instant::now() + Duration::from_secs(5);
        while UnixStream::connect(broker.socket()).is_err() {
            assert!(Instant::now() < deadline, "files.sock never appeared");
            std::thread::sleep(Duration::from_millis(20));
        }
        broker
    }

    fn socket(&self) -> PathBuf {
        self.base
            .join("home/winvm-state/instances/vm1/keeper/files.sock")
    }

    fn home(&self) -> PathBuf {
        self.base.join("home")
    }

    fn transfer(&self) -> PathBuf {
        self.home().join("winvm-transfer/vm1")
    }

    fn connect(&self) -> UnixStream {
        let stream = UnixStream::connect(self.socket()).expect("connect to files.sock");
        stream
            .set_read_timeout(Some(Duration::from_secs(30)))
            .expect("timeout");
        stream
    }

    fn ask(&self, header: &Value) -> Value {
        let stream = self.connect();
        writeln!(&stream, "{header}").expect("send the header");
        line(&mut BufReader::new(&stream))
    }

    fn read(&self, root: &str, path: &str) -> Result<Vec<u8>, Value> {
        let stream = self.connect();
        writeln!(
            &stream,
            "{}",
            json!({ "op": "read", "root": root, "path": path })
        )
        .expect("send the header");
        let mut reader = BufReader::new(&stream);
        let head = line(&mut reader);
        if head["ok"] != true {
            return Err(head);
        }
        let size = head["size"].as_u64().expect("a size");
        let mut data = vec![0; usize::try_from(size).expect("fits")];
        reader.read_exact(&mut data).expect("the file's bytes");
        assert_eq!(line(&mut reader), json!({ "ok": true }));
        Ok(data)
    }

    fn write(&self, root: &str, path: &str, data: &[u8]) -> Value {
        let stream = self.connect();
        writeln!(
            &stream,
            "{}",
            json!({ "op": "write", "root": root, "path": path, "size": data.len() })
        )
        .expect("send the header");
        let mut reader = BufReader::new(&stream);
        let ready = line(&mut reader);
        if ready["ok"] != true {
            return ready;
        }
        (&stream).write_all(data).expect("send the body");
        line(&mut reader)
    }
}

impl Drop for Broker {
    fn drop(&mut self) {
        let _ = self.keeper.kill();
        let _ = self.keeper.wait();
        if self.base.starts_with("/private/tmp") && self.base.to_string_lossy().contains("/wkf-") {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
}

fn line(reader: &mut impl BufRead) -> Value {
    let mut text = String::new();
    reader.read_line(&mut text).expect("read a line");
    serde_json::from_str(&text).unwrap_or_else(|_| json!({ "unparsed": text }))
}

fn refused(answer: &Value) -> bool {
    answer["ok"] == false && answer["error"].is_string()
}

fn plant(base: &Path) {
    let root = base.join("home/winvm-transfer/vm1");
    fs::create_dir_all(root.join("sub")).expect("sub");
    fs::write(root.join("sub/inner.txt"), "inner").expect("inner");
    std::os::unix::fs::symlink(base.join("outside"), root.join("escape-dir")).expect("escape-dir");
    std::os::unix::fs::symlink(base.join("outside/secret.txt"), root.join("leaf-link"))
        .expect("leaf-link");
    std::os::unix::fs::symlink("sub", root.join("in-link")).expect("in-link");
    fs::write(root.join("single"), "one").expect("single");
    fs::hard_link(root.join("single"), root.join("hard")).expect("hard link");
    fs::hard_link(base.join("outside/secret.txt"), root.join("hard-out")).expect("hard link out");
    let fifo =
        std::ffi::CString::new(root.join("fifo").to_string_lossy().as_bytes()).expect("path");
    // SAFETY: mkfifo with a valid NUL-terminated path.
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
}

#[test]
fn files_sock_is_private_to_the_user() {
    let broker = Broker::start(None);
    let mode = fs::metadata(broker.socket())
        .expect("files.sock")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn writes_reads_lists_stats_and_makes_folders_in_the_transfer_folder() {
    let broker = Broker::start(None);
    assert_eq!(
        broker.write("transfer", "a/b/c.txt", b"hello\n")["ok"],
        true
    );
    assert_eq!(
        fs::read(broker.transfer().join("a/b/c.txt")).expect("written"),
        b"hello\n"
    );
    assert_eq!(
        broker.read("transfer", "a/b/c.txt").expect("read back"),
        b"hello\n"
    );
    assert_eq!(
        broker.write("~/winvm-transfer/vm1", "a/b/c.txt", b"again")["ok"],
        true
    );
    assert_eq!(
        broker.read("transfer", "a/b/c.txt").expect("replaced"),
        b"again"
    );
    assert_eq!(broker.write("transfer", "empty", b"")["ok"], true);
    assert_eq!(broker.read("transfer", "empty").expect("empty"), b"");

    let listed = broker.ask(&json!({ "op": "list", "root": "transfer", "path": "a/b" }));
    assert_eq!(
        listed["entries"],
        json!([{ "name": "c.txt", "kind": "file", "size": 5, "links": 1 }])
    );
    let top = broker.ask(&json!({ "op": "list", "root": "transfer", "path": "" }));
    assert_eq!(
        (&top["entries"][0]["name"], &top["entries"][0]["kind"]),
        (&json!("a"), &json!("dir"))
    );

    let stat = broker.ask(&json!({ "op": "stat", "root": "transfer", "path": "a/b/c.txt" }));
    assert_eq!(
        (stat["kind"].clone(), stat["size"].clone()),
        (json!("file"), json!(5))
    );
    let missing = broker.ask(&json!({ "op": "stat", "root": "transfer", "path": "nope" }));
    assert_eq!(missing["code"], "not-found");

    assert_eq!(
        broker.ask(&json!({ "op": "mkdir", "root": "transfer", "path": "x/y/z" }))["ok"],
        true
    );
    assert!(broker.transfer().join("x/y/z").is_dir());
    assert_eq!(
        broker.ask(&json!({ "op": "mkdir", "root": "transfer", "path": "x/y/z" }))["ok"],
        true
    );
    let leftovers: Vec<_> = fs::read_dir(broker.transfer().join("a/b"))
        .expect("a/b")
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(leftovers, ["c.txt"]);
}

#[test]
fn unsafe_names_and_paths_are_refused() {
    let broker = Broker::start(None);
    for path in [
        "..",
        "../x",
        "sub/../../x",
        "/etc/hosts",
        "a//b",
        "a/",
        "./a",
        ".hidden",
        "sub/.ssh/id",
        "a\0b",
        "a\\b",
        "C:x",
        "tab\there",
        &"n".repeat(256),
        &"a/".repeat(600),
    ] {
        let read = broker.read("transfer", path);
        assert!(read.as_ref().is_err_and(refused), "read {path:?}: {read:?}");
        let wrote = broker.write("transfer", path, b"x");
        assert!(refused(&wrote), "write {path:?}: {wrote}");
    }
    assert!(!broker.base.join("x").exists());
    assert!(!broker.home().join("winvm-transfer/x").exists());
}

#[test]
fn symlinks_hard_links_and_special_files_are_refused_even_inside_the_root() {
    let broker = Broker::start(None);
    plant(&broker.base);
    for path in [
        "escape-dir/secret.txt",
        "leaf-link",
        "in-link/inner.txt",
        "hard",
        "hard-out",
        "fifo",
        "sub",
    ] {
        let started = Instant::now();
        let read = broker.read("transfer", path);
        assert!(read.as_ref().is_err_and(refused), "read {path}: {read:?}");
        assert!(started.elapsed() < Duration::from_secs(5), "{path} hung");
    }
    let _socket = UnixListener::bind(broker.transfer().join("sock")).expect("a socket file");
    assert!(broker.read("transfer", "sock").is_err_and(|e| refused(&e)));
    assert_eq!(
        broker
            .read("transfer", "sub/inner.txt")
            .expect("plain file"),
        b"inner"
    );

    for path in [
        "escape-dir/pwn.txt",
        "leaf-link",
        "in-link/pwn.txt",
        "hard",
        "fifo",
        "sub",
        "sock",
    ] {
        assert!(
            refused(&broker.write("transfer", path, b"pwn")),
            "write {path}"
        );
    }
    let mkdir = broker.ask(&json!({ "op": "mkdir", "root": "transfer", "path": "escape-dir/new" }));
    assert!(refused(&mkdir));
    let list = broker.ask(&json!({ "op": "list", "root": "transfer", "path": "escape-dir" }));
    assert!(refused(&list));
    assert_eq!(
        fs::read_to_string(broker.base.join("outside/secret.txt")).expect("secret"),
        "secret"
    );
    assert_eq!(
        fs::read_to_string(broker.transfer().join("single")).expect("single"),
        "one"
    );
    assert!(!broker.base.join("outside/pwn.txt").exists());
    assert!(!broker.base.join("outside/new").exists());
    assert!(fs::symlink_metadata(broker.transfer().join("leaf-link"))
        .expect("link")
        .is_symlink());

    let listed = broker.ask(&json!({ "op": "list", "root": "transfer", "path": "" }));
    let kinds: Vec<(String, String)> = listed["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .map(|e| {
            (
                e["name"].as_str().unwrap_or("").to_owned(),
                e["kind"].as_str().unwrap_or("").to_owned(),
            )
        })
        .collect();
    assert!(kinds.contains(&("leaf-link".to_owned(), "symlink".to_owned())));
    assert!(kinds.contains(&("fifo".to_owned(), "other".to_owned())));
}

#[test]
fn a_transfer_folder_that_is_a_symlink_is_refused() {
    let broker = Broker::start(None);
    fs::create_dir_all(broker.home().join("winvm-transfer")).expect("winvm-transfer");
    std::os::unix::fs::symlink(broker.base.join("outside"), broker.transfer()).expect("link");
    assert!(broker
        .read("transfer", "secret.txt")
        .is_err_and(|e| refused(&e)));
    assert!(refused(&broker.write("transfer", "pwn.txt", b"x")));
    assert!(!broker.base.join("outside/pwn.txt").exists());
}

#[test]
fn a_name_that_differs_only_in_case_or_accents_is_not_overwritten() {
    let broker = Broker::start(None);
    assert_eq!(
        broker.write("transfer", "README.txt", b"original")["ok"],
        true
    );
    let insensitive = broker.transfer().join("readme.txt").exists();
    let other = broker.write("transfer", "readme.txt", b"clobber");
    if insensitive {
        assert!(refused(&other), "{other}");
        assert_eq!(
            broker.ask(&json!({ "op": "mkdir", "root": "transfer", "path": "Docs" }))["ok"],
            true
        );
        assert!(refused(&broker.write("transfer", "docs/x.txt", b"x")));
    }
    assert_eq!(
        broker.read("transfer", "README.txt").expect("original"),
        b"original"
    );
    assert_eq!(
        broker.write("transfer", "caf\u{e9}.txt", b"nfc")["ok"],
        true
    );
    let same = broker.transfer().join("cafe\u{301}.txt").exists();
    let nfd = broker.write("transfer", "cafe\u{301}.txt", b"nfd!");
    if same {
        assert!(refused(&nfd), "{nfd}");
    }
    assert_eq!(
        broker.read("transfer", "caf\u{e9}.txt").expect("nfc"),
        b"nfc"
    );
}

#[test]
fn folder_rules_come_from_the_policy_and_nothing_else() {
    let broker = Broker::start(Some(&json!({ "agents": { "winvm": { "folders": [
        { "path": "~/Shared", "ops": ["read"] },
        { "path": "~", "ops": ["read"] },
    ] } } })));
    fs::create_dir_all(broker.home().join("Shared")).expect("Shared");
    fs::write(broker.home().join("Shared/doc.txt"), "doc").expect("doc");
    fs::create_dir_all(broker.home().join("Library")).expect("Library");
    fs::write(broker.home().join("Library/key"), "key").expect("key");
    assert_eq!(broker.read("~/Shared", "doc.txt").expect("allowed"), b"doc");
    assert!(refused(&broker.write("~/Shared", "new.txt", b"x")));
    assert!(!broker.home().join("Shared/new.txt").exists());
    for (root, path) in [
        ("~/Elsewhere", "x"),
        ("Shared", "doc.txt"),
        ("/", "etc/hosts"),
        (broker.home().to_str().expect("utf-8"), "Shared/doc.txt"),
        ("~", "Library/key"),
        ("~", ".config/winvm/settings.json"),
        ("~", "winvm-state/instances/vm1/keeper/spec.json"),
        ("~/Shared", "../Library/key"),
    ] {
        let read = broker.read(root, path);
        assert!(read.as_ref().is_err_and(refused), "{root} {path}: {read:?}");
    }
    assert_eq!(
        broker.read("~", "Shared/doc.txt").expect("home rule"),
        b"doc"
    );
}

#[test]
fn a_malformed_policy_refuses_every_folder_including_the_transfer_folder() {
    let broker = Broker::start(Some(&json!({ "agents": { "winvm": { "folders": [
        { "path": "~/.ssh", "ops": ["read"] },
    ] } } })));
    let wrote = broker.write("transfer", "x.txt", b"x");
    assert!(refused(&wrote));
    assert!(
        wrote["error"]
            .as_str()
            .is_some_and(|e| e.contains("until it's fixed")),
        "{wrote}"
    );
    fs::write(broker.home().join(".config/winvm/settings.json"), "{").expect("break the JSON");
    assert!(refused(&broker.write("transfer", "x.txt", b"x")));
    fs::write(broker.home().join(".config/winvm/settings.json"), "{}").expect("fix it");
    assert_eq!(broker.write("transfer", "x.txt", b"x")["ok"], true);
}

#[test]
fn a_protected_folder_allowed_for_one_vm_only_is_a_malformed_policy() {
    let broker = Broker::start(Some(
        &json!({ "agents": { "instances": { "vm1": { "folders": [
        { "path": "~/Documents", "ops": ["read", "write"] },
    ] } } } }),
    ));
    assert!(refused(&broker.write("~/Documents", "x.txt", b"x")));
    assert!(refused(&broker.write("transfer", "x.txt", b"x")));
    assert!(!broker.home().join("Documents").exists());
}

#[test]
fn bad_headers_are_refused() {
    let broker = Broker::start(None);
    for header in [
        json!({ "op": "delete", "root": "transfer", "path": "x" }),
        json!({ "op": "read", "root": "transfer" }),
        json!({ "op": "read", "path": "x" }),
        json!({ "op": "read", "root": "transfer", "path": "x", "size": 1 }),
        json!({ "op": "write", "root": "transfer", "path": "x" }),
        json!({ "op": "write", "root": "transfer", "path": "x", "size": -1 }),
        json!({ "op": "read", "root": "transfer", "path": "x", "mac_path": "/etc/hosts" }),
        json!({ "op": "read", "root": "transfer", "path": "x", "protocol": 5 }),
        json!({ "op": "read", "root": "transfer", "path": "" }),
        json!(["read"]),
    ] {
        let answer = broker.ask(&header);
        assert_eq!(answer["code"], "bad-request", "{header}: {answer}");
    }
    let stream = broker.connect();
    (&stream).write_all(b"not json\n").expect("send");
    assert_eq!(line(&mut BufReader::new(&stream))["code"], "bad-request");
    assert_eq!(
        broker.ask(&json!({ "op": "stat", "root": "transfer", "path": "", "protocol": 4 }))["ok"],
        true
    );
}

#[test]
fn a_short_body_leaves_no_file_behind() {
    let broker = Broker::start(None);
    let stream = broker.connect();
    writeln!(
        &stream,
        "{}",
        json!({ "op": "write", "root": "transfer", "path": "short.bin", "size": 100 })
    )
    .expect("header");
    let mut reader = BufReader::new(&stream);
    assert_eq!(line(&mut reader)["ready"], true);
    (&stream).write_all(&[7; 10]).expect("part of the body");
    stream
        .shutdown(std::net::Shutdown::Write)
        .expect("shutdown");
    let answer = line(&mut reader);
    assert!(refused(&answer), "{answer}");
    let names: Vec<_> = fs::read_dir(broker.transfer())
        .expect("transfer")
        .flatten()
        .collect();
    assert!(names.is_empty(), "{names:?}");
}

fn digest(bytes: &[u8]) -> (usize, u64) {
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3)
    });
    (bytes.len(), hash)
}

fn pattern(size: usize, seed: u32) -> Vec<u8> {
    let mut x = seed.wrapping_mul(2_654_435_761) | 1;
    (0..size)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x.to_le_bytes()[0]
        })
        .collect()
}

#[test]
fn a_large_file_streams_both_ways() {
    let broker = Broker::start(None);
    let data = pattern(64 * 1024 * 1024 + 123, 1);
    let wrote = broker.write("transfer", "big/large.bin", &data);
    assert_eq!(wrote, json!({ "ok": true, "size": data.len() }));
    assert_eq!(
        fs::metadata(broker.transfer().join("big/large.bin"))
            .expect("big")
            .len(),
        data.len() as u64
    );
    let back = broker.read("transfer", "big/large.bin").expect("read back");
    assert_eq!(digest(&back), digest(&data));
}

#[test]
fn connections_are_served_at_once_even_while_one_stalls() {
    let broker = Arc::new(Broker::start(None));
    let stalled = broker.connect();
    (&stalled).write_all(b"{\"op\":").expect("half a header");
    let writer = broker.connect();
    writeln!(
        &writer,
        "{}",
        json!({ "op": "write", "root": "transfer", "path": "slow.bin", "size": 4 })
    )
    .expect("header");
    let mut slow = BufReader::new(&writer);
    assert_eq!(line(&mut slow)["ready"], true);
    let workers: Vec<_> = (0..8u32)
        .map(|i| {
            let broker = Arc::clone(&broker);
            std::thread::spawn(move || {
                let data = pattern(256 * 1024, i + 2);
                let path = format!("w{i}/f.bin");
                assert_eq!(broker.write("transfer", &path, &data)["ok"], true);
                assert_eq!(
                    digest(&broker.read("transfer", &path).expect("read")),
                    digest(&data)
                );
            })
        })
        .collect();
    for worker in workers {
        worker.join().expect("a worker");
    }
    (&writer).write_all(b"done").expect("finish the slow body");
    assert_eq!(line(&mut slow)["ok"], true);
    assert_eq!(
        fs::read(broker.transfer().join("slow.bin")).expect("slow"),
        b"done"
    );
    drop(stalled);
}

#[test]
fn swapping_a_folder_for_a_symlink_mid_flight_never_reaches_outside() {
    let broker = Arc::new(Broker::start(None));
    assert_eq!(
        broker.write("transfer", "sub/inner.txt", b"inner")["ok"],
        true
    );
    let root = broker.transfer();
    let outside = broker.base.join("outside");
    let stop = Arc::new(AtomicBool::new(false));
    let swapper = {
        let stop = Arc::clone(&stop);
        let root = root.clone();
        std::thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                let _ = fs::rename(root.join("sub"), root.join("sub-real"));
                let _ = std::os::unix::fs::symlink(&outside, root.join("sub"));
                std::thread::yield_now();
                let _ = fs::remove_file(root.join("sub"));
                let _ = fs::rename(root.join("sub-real"), root.join("sub"));
            }
        })
    };
    fs::write(broker.base.join("outside/inner.txt"), "secret").expect("decoy");
    for i in 0..200 {
        if let Ok(data) = broker.read("transfer", "sub/inner.txt") {
            assert_eq!(data, b"inner");
        }
        let _ = broker.write("transfer", &format!("sub/pwn{i}.txt"), b"pwn");
    }
    stop.store(true, Ordering::SeqCst);
    swapper.join().expect("the swapper");
    let escaped: Vec<_> = fs::read_dir(broker.base.join("outside"))
        .expect("outside")
        .flatten()
        .map(|e| e.file_name())
        .filter(|n| n.to_string_lossy().starts_with("pwn"))
        .collect();
    assert!(escaped.is_empty(), "{escaped:?}");
}

#[test]
fn list_entries_carry_their_link_count() {
    let broker = Broker::start(None);
    assert_eq!(broker.write("transfer", "one", b"1")["ok"], true);
    assert_eq!(broker.write("transfer", "two", b"2")["ok"], true);
    fs::hard_link(
        broker.transfer().join("two"),
        broker.transfer().join("twin"),
    )
    .expect("link");
    let listed = broker.ask(&json!({ "op": "list", "root": "transfer", "path": "" }));
    let links: Vec<_> = listed["entries"]
        .as_array()
        .expect("entries")
        .iter()
        .map(|e| (e["name"].clone(), e["links"].clone()))
        .collect();
    assert_eq!(
        links,
        [
            (json!("one"), json!(1)),
            (json!("twin"), json!(2)),
            (json!("two"), json!(2)),
        ]
    );
}

#[test]
fn stale_temp_files_named_in_the_journal_are_removed_at_start() {
    let keeper = "home/winvm-state/instances/vm1/keeper";
    let broker = Broker::start_with(
        Some(&json!({ "agents": { "winvm": { "folders": [
            { "path": "~/Shared", "ops": ["read"] },
        ] } } })),
        |base| {
            let transfer = base.join("home/winvm-transfer/vm1");
            fs::create_dir_all(transfer.join("sub")).expect("sub");
            fs::create_dir_all(base.join("home/Shared")).expect("Shared");
            for path in [
                "winvm-transfer/vm1/.winvm-123-0.part",
                "winvm-transfer/vm1/sub/.winvm-123-1.part",
                "winvm-transfer/vm1/.winvm-123-2.part",
                "winvm-transfer/vm1/.winvm-123-x.part",
                "winvm-transfer/vm1/keep.txt",
                "Shared/.winvm-123-3.part",
            ] {
                fs::write(base.join("home").join(path), "stale").expect("plant");
            }
            std::os::unix::fs::symlink(
                base.join("outside/secret.txt"),
                transfer.join(".winvm-123-4.part"),
            )
            .expect("symlink");
            fs::write(
                base.join(keeper).join("files-parts.json"),
                json!([
                    { "root": "transfer", "dir": [], "name": ".winvm-123-0.part" },
                    { "root": "transfer", "dir": ["sub"], "name": ".winvm-123-1.part" },
                    { "root": "transfer", "dir": [], "name": ".winvm-123-x.part" },
                    { "root": "transfer", "dir": [], "name": "keep.txt" },
                    { "root": "transfer", "dir": [], "name": ".winvm-123-4.part" },
                    { "root": "~/Shared", "dir": [], "name": ".winvm-123-3.part" },
                ])
                .to_string(),
            )
            .expect("journal");
        },
    );
    let home = broker.home();
    assert!(!broker.transfer().join(".winvm-123-0.part").exists());
    assert!(!broker.transfer().join("sub/.winvm-123-1.part").exists());
    for kept in [
        "winvm-transfer/vm1/.winvm-123-2.part",
        "winvm-transfer/vm1/.winvm-123-x.part",
        "winvm-transfer/vm1/keep.txt",
        "Shared/.winvm-123-3.part",
    ] {
        assert!(home.join(kept).exists(), "{kept}");
    }
    assert!(broker
        .transfer()
        .join(".winvm-123-4.part")
        .symlink_metadata()
        .is_ok());
    assert!(broker.base.join("outside/secret.txt").exists());
    let journal = broker.base.join(keeper).join("files-parts.json");
    assert!(!journal.exists());

    let stream = broker.connect();
    writeln!(
        &stream,
        "{}",
        json!({ "op": "write", "root": "transfer", "path": "sub/slow.bin", "size": 4 })
    )
    .expect("header");
    let mut reader = BufReader::new(&stream);
    assert_eq!(line(&mut reader)["ready"], true);
    let pending: Value =
        serde_json::from_slice(&fs::read(&journal).expect("the journal")).expect("JSON");
    let name = pending[0]["name"].as_str().expect("a temp name");
    assert_eq!(
        (&pending[0]["root"], &pending[0]["dir"]),
        (&json!("transfer"), &json!(["sub"]))
    );
    assert!(broker.transfer().join("sub").join(name).is_file());
    assert_eq!(
        fs::metadata(&journal)
            .expect("journal")
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    (&stream).write_all(b"done").expect("body");
    assert_eq!(line(&mut reader)["ok"], true);
    assert!(!journal.exists());
}

#[test]
fn a_malformed_journal_is_ignored_and_removed() {
    let keeper = "home/winvm-state/instances/vm1/keeper";
    let broker = Broker::start_with(None, |base| {
        fs::write(base.join(keeper).join("files-parts.json"), "{").expect("journal");
    });
    assert!(!broker.base.join(keeper).join("files-parts.json").exists());
    assert_eq!(broker.write("transfer", "x.txt", b"x")["ok"], true);
}
