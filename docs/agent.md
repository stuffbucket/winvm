# The in-guest agent

The agent is a small HTTP server that runs inside the Windows guest. winvm
uses it to run commands, copy files, and start programs on the guest's
desktop. It is much faster than the QEMU guest agent (qemu-ga), which winvm
uses to install the agent and as a fallback when the agent is not running.

## Using it

```sh
winvm agent install            # install (or reinstall) the agent in a running guest
winvm agent status [--json]    # is it answering, which version, which host port
winvm agent connect [--json]   # update it if need be, then print its address and token (for the app)
winvm exec -- cmd /c ver       # runs through the agent when it answers
winvm exec --qga -- whoami     # force qemu-ga instead
winvm put  <host path> <guest path>   # a file, or a folder and everything in it
winvm get  <guest path> <host path>   # a file, or a folder and everything in it
winvm dir  ['C:\Users']          # a guest folder (default the Desktop); --all, --places, --json
winvm mkdir | mv | cp | rm ...   # change the guest's files (see files.md)
winvm launch -- notepad.exe    # start a program on the desktop and return at once
winvm terminal                 # a shell in the guest, in this terminal
```

All of these take `-i <instance>`. Images built by `winvm build` already
contain the agent, so you usually don't need `agent install`.

`exec`, `put`, `get` and `launch` use the agent if it answers within 1.5
seconds. Otherwise they fall back to qemu-ga. Pass `--qga`, or set
`WINVM_NO_AGENT=1`, to always use qemu-ga. For other ways to move files, see
[Getting files in and out](files.md).

The two channels run as different users:

| | agent | qemu-ga |
|---|---|---|
| runs as | the logged-on Administrator, in the desktop session | SYSTEM, in session 0 |
| programs it starts | appear on the desktop | are invisible |
| `%LOCALAPPDATA%`, `HKCU` | the user's | SYSTEM's |

So `whoami` prints the Administrator account through the agent and
`nt authority\system` through qemu-ga.

### How fast it is

Measured on `win11-arm64`, M-series Mac, 2026-10-22:

| | agent | qemu-ga |
|---|---|---|
| `cmd /c echo` round trip | about 10 ms | 70-160 ms |
| PowerShell command | about 10-13 ms (first call about 1.2 s) | 2-7 s |
| copy 128 MiB in / out | about 290 / 67 MiB/s | much slower (base64 over a serial channel) |
| GUI program's window appears | 170-390 ms | about 500 ms |

After a cold `winvm start`, the agent answers about 3.4 seconds after `start`
returns.

### Terminal

`winvm terminal` opens a shell in the guest in your Mac terminal. Every key
goes to the guest, Ctrl-C included, and resizing your window resizes the
guest's. It ends when the shell does, with the shell's exit code.

```sh
winvm terminal [-i name] [--shell pwsh|powershell|cmd] [--cwd PATH]
winvm terminal [-i name] [--shell ..] [--cwd ..] --connect --json
winvm terminal [-i name] --shells [--json]
```

The shell is PowerShell 7 (`pwsh`) unless you pick Windows PowerShell or
`cmd`, and starts in the user's profile folder unless you give `--cwd`. An
image built before PowerShell 7 was part of images gets Windows PowerShell
instead, with a note in the terminal saying so.

`--shells` says which shells the guest has, so a client can offer only
those: with `--json`, one line such as
`{"pwsh":false,"powershell":true,"cmd":true}`. It looks for PowerShell 7
where the agent does (its install folder, then `PATH`), through the agent's
ordinary exec. The Mac app asks once per instance and opens Windows
PowerShell where PowerShell 7 is missing.

Shells run as the logged-on Administrator, elevated: images have UAC off, so
`whoami /groups` shows `High Mandatory Level`. For a SYSTEM command line, use
`winvm exec --qga`.

`--connect --json` is for another program that shows the terminal itself,
such as the Mac app. It makes sure the agent is current and answering, then
prints one line:

```json
{"url":"ws://127.0.0.1:<hostPort>/term?shell=pwsh","protocols":["winvm-term","winvm-token.<token>"]}
```

Open a WebSocket to `url` (add `&cols=N&rows=M` for the starting size),
offering `protocols`. The agent answers with the `winvm-term` subprotocol.
Then:

- binary frames are terminal bytes, both ways: keystrokes in, output out;
- the client may send the text frame `{"type":"resize","cols":N,"rows":M}`;
- when the shell exits, the agent sends `{"type":"exit","code":N}` and closes;
- on a failure it sends `{"type":"error","message":"..."}` and closes.

Closing the WebSocket ends the shell and everything started from it. Several
terminals can be open at once. A client that can set headers may send
`Authorization: Bearer <token>` instead of the token subprotocol.

## Using it from TypeScript (`agent.ts`)

```ts
import * as agent from "./agent"

const c = await agent.ensure(name)    // connect; else adopt an agent already in the guest; else install
const c = await agent.connect(name)   // null when no agent answers
await agent.install(name, { log })    // force a (re)install

await c.exec(argv, { cwd, env, stdin, timeoutMs, verbatim })  // {code, stdout, stderr, ms, timedOut, omittedBytes?}
await c.pwsh(script)                  // a warm Windows PowerShell: {code, output, ms, timedOut}
await c.put(guestPath, data)          // data: bytes, string, Blob or stream
await c.putFile(hostPath, guestPath)
await c.get(guestPath)                // throws AgentError with status 404 if the file is missing
await c.getFile(guestPath, hostPath)
await c.list(guestPath, { hidden, limit })  // a folder: {path, parent, entries, total, places}
await c.mkdir(guestPath)              // a new folder: {path}
await c.rename(from, to)              // rename, or move to a full path: {path}
await c.copy(from, to)                // a file or a whole folder: {path}
await c.remove(paths, { recycle })    // to the Recycle Bin unless recycle is false: {deleted}
await c.launch(argv, { cwd, env })    // start on the desktop, detached: {pid}
await c.procs()                       // [{pid, name, session}]
await c.kill(pid, { tree })           // kills the whole tree unless tree is false
await c.health()                      // {version, pid, arch, session, uptimeMs, ...}
await c.ui({ op, ... })               // UI Automation; use ui.ts instead (see gui.md)
await c.display({ op, ... })          // screen size and scaling; use guestdisplay.ts (windows-vm-qemu.md#the-display)

agent.qgaLaunch(name, argv)           // start a GUI program over qemu-ga, without the agent
```

`ensure` waits up to 15 seconds for an agent that is still starting after
logon, before it decides to install one.

Errors throw `AgentError`, which has the HTTP `status`, and a `code` when the
agent gives one: `list` throws `notfound` (404), `denied` (403) or `notdir`
(400). `mkdir`, `rename`, `copy` and `remove` throw those too, and `exists`
(409: the target is taken; they never replace anything), `busy` (409: a
program has it open), `into` (400: a folder into itself), `bad` (400) and
`unavailable` (501: no Recycle Bin, outside Windows).

`list` returns folders first, then files, each sorted by name as Explorer
sorts them. Each entry is `{name, dir, size, modified, hidden}`; `size` and
`modified` are null when Windows won't say. Hidden and system entries are
left out unless you pass `hidden: true`. A folder with more than `limit`
entries (5000 by default) returns the first `limit`, and `total` says how many
there are. `places` lists the known folders that exist: the agent user's
Desktop, Documents and Downloads, their profile, `C:\work`, and the drives.
With no path, `list` lists the Desktop.

`exec` takes an argument list, not a shell command line. Bun quotes arguments
in a way that `cmd.exe` does not always parse. For `cmd /c` with embedded
quotes, pass `verbatim: true`.

## For developers: how it works

### Connection

The host reaches the agent at `127.0.0.1:<hostPort>`, which QEMU forwards to
port 7801 in the guest. winvm adds this forward at runtime with the HMP
command `hostfwd_add`. It is not on the QEMU command line, because the
command line is part of a save's compatibility hash (saves.ts), and adding a
forward there would make existing saves incompatible.

The forward ends when its QEMU process ends. `qemu.launch` adds it again for
every instance that has an agent (agentfwd.ts `restoreForward`), so it
survives start, load, stow and golden resets.

`<instance>/agent.json` (mode 0600) holds `{token, hostPort}`. winvm picks a
free host port the first time and keeps it. If that port is taken later, it
picks a new one.

The same code (agentfwd.ts `forwardPort`) forwards a second port for an
instance whose drives were ever opened in Finder: `127.0.0.1:<hostPort>` to
the guest's SMB port, 445, with the port kept in `<instance>/smb.json`
(`ensureSmbForward`). `restoreForward` puts it back next to the agent's on
every launch, so it too stays off the command line and out of the save hash.
See [Open Windows' drives in Finder](files.md#open-windows-drives-in-finder).
`POST /smb/setup {user, password}` is the agent route that sets the guest up
for it; the password travels in the request body, never on a command line,
and the agent never logs it.

Inside the guest, `http://10.0.2.2:<port>` reaches the host's loopback.
`agent install` uses this to serve bun to a guest that has none.

### Authentication

Each instance has a random 32-byte token. The host writes it over qemu-ga to
`C:\ProgramData\winvm\agent\token`, readable only by Administrators and
SYSTEM. A file created under ProgramData is readable by every user, so the
agent's directory does not inherit from ProgramData: it grants Administrators
and SYSTEM only, and its files inherit that. `agent-install.ps1` locks it
before copying anything in and then resets every file in it. Before each token
write, the host locks it again and gives an existing token, perhaps from an
image built before the lock, to Administrators with that inherited ACL
(`writeToken` in `agent.ts`). Every request must send
`Authorization: Bearer <token>`, except that `GET /term` may offer the
subprotocol `winvm-token.<token>` instead, because a browser's WebSocket
cannot set headers (see [Terminal](#terminal)). Without a
token file, the agent refuses every request.

The agent re-reads the token file when it changes. This lets the host take
over an agent that was built into the image or restored from another
instance's save: it writes its own token, and the agent accepts it without a
restart.

The agent accepts connections only from 10.0.2.2 (the host) and loopback. A
firewall rule allows the port for the agent's program from 10.0.2.2 only.

### Files in the guest

Everything is in `C:\ProgramData\winvm\agent\`:

- `bun.exe`: the agent's own copy of bun.
- `guestagent.ts`: the agent.
- `winvm-ui.exe`: the UI Automation helper behind `POST /ui`, compiled at
  install from `assets/winvm-ui.cs`. See [gui.md](gui.md#how-ui-automation-works).
- `runinsession.exe`: starts programs detached, compiled at install from
  `assets/runinsession.cs`.
- `conpty.exe`: one terminal session, compiled at install from
  `assets/conpty.cs`. See [Terminals](#terminals).
- `token` and `agent.log`.

The registry value `HKLM\...\Run\winvm-agent` starts the agent at every logon
in the user's session, through `conhost.exe --headless` so it has no window.
It runs with `--supervise`, which restarts the agent if it exits. The agent
also closes the audit-mode Sysprep dialog after logon.

A supervisor is single-instance per port. The Run key at logon and the
installer's own start (`agent-install.ps1` step 7, when someone is logged on)
can overlap, and each starts a supervisor. Only one agent can bind the port;
the other's child exits with code 2 ("could not start"). The supervisor then
asks `GET /health` on `127.0.0.1:<port>` (the token from `--token-file` goes
to that loopback port only; a 401 from an agent counts, since it is still the
one holding the port):

- An agent answers: another supervisor won. The loser logs one line to
  `agent.log` (`another agent already serves port N; exiting`) and exits 0.
- The port is held but nothing answers (a stale listener): it retries with the
  usual backoff (1 s doubling to 30 s) for ten minutes, then logs once and
  gives up.
- Any other exit code is a crash: restart with backoff, as before. A clean
  exit (`/exit`) ends the supervisor.

Whichever agent binds first wins, so the outcome does not depend on which
supervisor started first. The installer also stops every `bun.exe` running
`guestagent.ts` from its directory, supervisors first (found by their command
line), before it replaces the files, and again just before it starts the new
tree.

An existing guest that already has a duplicate supervisor (agent version 11 or
older) is cleaned by `winvm agent connect`: its version is not the current
one, so it reinstalls, and step 1 ends both supervisors. Without reinstalling, end the
supervisors that are not the parent of the agent holding the port, in the
guest (`winvm exec -i NAME -- powershell -NoProfile -Command "..."`):

```powershell
$a = (Get-NetTCPConnection -LocalPort 7801 -State Listen).OwningProcess
$keep = (Get-CimInstance Win32_Process -Filter "ProcessId=$a").ParentProcessId
Get-CimInstance Win32_Process -Filter "Name='bun.exe'" |
  Where-Object { $_.CommandLine -like '*--supervise*' -and $_.ProcessId -ne $keep } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

The duplicate's own agent child already exited, so only the idle supervisor
goes.

### Folder listings

`GET /fs/list` reads the folder with `readdir` and stats only the entries it
returns, plus links (to learn whether they lead to a folder), 256 at a time.
`C:\Windows\WinSxS`, about 17,000 entries, lists its first 5000 in about half a
second.
Node can't read Windows' hidden attribute, so the spawner runs `cmd /u /c dir
/b /a:h` alongside `readdir`. `/u` makes cmd write UTF-16 to the pipe, so names
outside the OEM code page survive.

### Shared folder change notices

`POST /fs/touch {root, paths}` moves each path's modification time (under
`root`, a shared folder's drive such as `Z:\`) forward a millisecond and back,
or its nearest existing folder's when the path is gone. WinFsp reports the
write, so Windows' change notifications fire for a change made on the Mac
side, which virtio-fs does not report. The control service calls it for each
batch of changes it sees in the shared folder (`sharewatch.ts`); see
[files.md](files.md#for-developers). At most 2000 paths a call; the host sends
`.` for a bigger change. Agent version 10 has both this and `/smb/setup`.

### Changing files

`POST /fs/mkdir`, `/fs/rename`, `/fs/copy` and `/fs/delete` use Bun's fs
calls in the agent's own process. `rename` checks that the target is free
first (a change of case alone is still a rename) and, across drives, copies
and then deletes. `copy` copies links as links.

`/fs/delete` with `recycle` (the default) sends each item to the Recycle Bin
with shell32's `SHFileOperation`, compiled once into the spawner's warm
PowerShell, with flags that never show a dialog (`FOF_ALLOWUNDO |
FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT`). Microsoft.VisualBasic's
`FileSystem.DeleteFile` can't recycle without allowing error dialogs, and a
dialog in the user's session would hold the request until someone closed
it. An item too big for the Recycle Bin is deleted for good, as Explorer
does when told not to ask. Every path is checked before anything is deleted.

### Processes

The agent runs as three processes: a supervisor, the HTTP server, and a
spawner. Every program the agent starts is started by the spawner, and the
spawner starts before the HTTP server listens.

The reason: on Windows, Bun's sockets are inheritable, and Bun starts child
processes with handle inheritance on. A program started by the HTTP server
would inherit the listening socket and keep port 7801 open after the agent
exited, so a new agent could not listen. bun:ffi is not available on Windows
ARM64, so the socket flag cannot be cleared. The spawner never has the
socket, so its children cannot inherit it.

The spawner starts launched programs through `runinsession.exe --self
--hidden`, which calls CreateProcess with no inherited handles and then exits.
Launched programs therefore keep running when the agent restarts. Console
programs get a console with no window. Node-style `detached` is not used: it
starts programs with no console at all, and Windows PowerShell started that
way exits without running anything.

### A command's environment and output

Each `exec` and `launch` (and so each terminal) gets the environment a newly
opened console would, not the one the agent started with: the spawner runs
`reg export` on `HKLM\SYSTEM\CurrentControlSet\Control\Session
Manager\Environment` and `HKCU\Environment`, then builds it as Windows does at
logon (`freshEnv`): the agent's own variables for what only logon sets
(USERPROFILE, APPDATA, ...), then the machine's, then the user's, REG_EXPAND_SZ
values expanded, the user's `Path` after the machine's, and the request's `env`
last. So a program that winget or an installer just put on `PATH` runs at
once, without restarting the agent. A variable deleted from the registry since
logon is still set. `reg export` writes UTF-16, so names and values outside
the console's code page survive. If the registry can't be read, the command
gets the agent's own environment and the agent logs why.

`exec` reads each output stream to its end but keeps only its first 256 KiB
and last 768 KiB (`EXEC_KEEP`), with a line `… [N bytes left out] …` where
the rest was, and `omittedBytes` in the response says how much each stream
lost. The MCP `run` tool tells the model so. Agent version 15 has both.

### Terminals

`GET /term` upgrades to a WebSocket. The HTTP server cannot start programs
itself (see Processes), so for each terminal the spawner starts `conpty.exe`
through `runinsession.exe`. `conpty.exe` creates a pseudo-console
(`CreatePseudoConsole`) at the requested size, starts the shell in it, and
connects back to a loopback port the agent listens on, naming its session
with a one-time key. Over that connection the two exchange small frames:
keystrokes and resizes one way, output and the exit code the other. The agent
relays them to and from the WebSocket.

The shell and everything it starts run in a job object that only
`conpty.exe` holds, and `conpty.exe` exits when its connection ends. So
closing the WebSocket, or the agent dying, ends the whole tree: nothing is
left running. A program started from a terminal, even a GUI one, closes with
the terminal; use `winvm launch` for programs that should stay.

`conpty.exe` is a separate program per session, started without inherited
handles, so it never holds the agent's listening socket, and a restarted
agent serves new terminals at once.

### Built into images

`winvm build` puts the agent on the setup media: `guestagent.ts`,
`agent-install.ps1`, the C# sources, and a Windows ARM64 `bun.exe`. During
setup, `provision.ps1` runs `agent-install.ps1 -NoStart`, which installs
everything and sets the Run key, with no token. An instance of that image
then needs only `agent.ensure(name)`: it writes the token, adds the forward,
and waits for the agent that started at logon.

For an image without the agent, `ensure` falls back to `agent.install`, which
copies the same files over qemu-ga and runs the same script.

### Bun issues found

Seen with Bun 1.3.14 on Windows ARM64:

- `Bun.write(path, response)` spins at 100% CPU forever on a response that
  comes through QEMU's user network. `getFile` streams the body in chunks
  instead.
- `mkdirSync(dir, { recursive: true })` throws EEXIST for `C:\Users\Public`.
- bun:ffi `dlopen` is not available ("TinyCC is disabled").
