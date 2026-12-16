import { styleText } from "node:util"

type Pairs = readonly (readonly [string, string])[]

interface Entry {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly summary: string
  readonly usage: readonly string[]
  readonly commands?: Pairs
  readonly options?: Pairs
  readonly notes?: readonly string[]
  readonly more?: true
}

interface Group {
  readonly title: string
  readonly entries: readonly Entry[]
}

const SERVICE_NOTE =
  "Runs in winvm's service: Ctrl-C leaves it running there. --wait queues it behind another operation instead of refusing it as busy."
const WAIT: readonly [string, string] = [
  "--wait",
  "queue behind a running operation instead of refusing",
]

const GROUPS: readonly Group[] = [
  {
    title: "Set up",
    entries: [
      {
        name: "setup",
        summary: "install host prerequisites and fetch pinned media",
        usage: ["setup [--no-media]"],
        options: [["--no-media", "skip fetching the pinned media"]],
      },
      {
        name: "doctor",
        summary: "check this Mac is ready to run winvm",
        usage: ["doctor [--json]"],
        notes: ["Also lists VMs an older winvm started that run unshielded."],
      },
      {
        name: "build",
        summary: "build a base image from a Windows 11 ISO (~20 min)",
        usage: [
          "build --iso <win11.iso> [--payload <dir>] [--bun <version>] [--image <name>]",
        ],
        options: [
          [
            "--iso <file>",
            "the Windows 11 ARM64 ISO (else $WINVM_ISO, else asked once)",
          ],
          ["--image <name>", 'what to call the image (default "win11-arm64")'],
        ],
      },
      {
        name: "create",
        summary: "make a new instance from an image, not started",
        usage: ["create [-i name] [--image <name>]"],
      },
      {
        name: "adopt",
        summary: "adopt an installed disk as a base image",
        usage: ["adopt <disk.qcow2> [--image <name>]"],
        more: true,
      },
      {
        name: "version",
        aliases: ["--version"],
        summary: "this winvm's version, build and pinned Windows runtime",
        usage: ["version [--json]"],
        more: true,
      },
      {
        name: "diagnose",
        summary: "explain a guest that misbehaved, from its files",
        usage: [
          "diagnose [-i name]",
          "diagnose [-i name] --input",
          "diagnose [-i name] --lag [--seconds N] [--sample]",
        ],
        options: [
          [
            "--input",
            "a running guest's mouse/keyboard path, live and read-only",
          ],
          [
            "--lag",
            "time the monitor, the agent and QEMU once a second, to see which layer stops answering in a stall",
          ],
          ["--seconds N", "how long --lag runs (default 60)"],
          ["--sample", "also profile QEMU's threads during a stall"],
        ],
        more: true,
      },
      {
        name: "timemachine",
        aliases: ["tm"],
        summary: "exclude the VM files from Time Machine backups",
        usage: ["timemachine [--yes]"],
        more: true,
      },
    ],
  },
  {
    title: "Run",
    entries: [
      {
        name: "start",
        summary: "start an instance, or recall its stow save",
        usage: [
          "start [-i name] [--boot] [--ephemeral] [--no-autosave] [--no-watch]",
        ],
        options: [
          ["--boot", "discard the stow save and boot cold"],
          [
            "--ephemeral",
            "boot cold, leaving the stow save alone, and take no baseline save",
          ],
          [
            "--no-autosave",
            "no baseline save on the first boot (to stop idle autosaves: winvm config autosave.enabled=false)",
          ],
          ["--no-watch", "no idle watcher: no autosave, stow or clock sync"],
          WAIT,
        ],
      },
      {
        name: "stop",
        summary: "shut Windows down",
        usage: ["stop [-i name]"],
      },
      {
        name: "status",
        summary: "what an instance is doing; all of them with no -i",
        usage: ["status [-i name] [--json]"],
        notes: ["Only reads: it never stops, starts or replaces anything."],
      },
      {
        name: "open",
        summary: "show the screen in Screen Sharing, or in the browser",
        usage: ["open [-i name] [--web] [--print] [--json]"],
        options: [
          ["--web", "open the browser view instead of Screen Sharing"],
          ["--print", "print the URL instead of opening it"],
          ["--json", "print the VNC ports and password for another client"],
        ],
      },
      {
        name: "stow",
        summary: "save and shut QEMU down; the next start recalls it",
        usage: ["stow [-i name]"],
      },
      {
        name: "kill",
        summary: "end QEMU at once, without shutting Windows down",
        usage: ["kill [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "reboot",
        summary: "restart Windows and wait until someone is logged on again",
        usage: ["reboot [-i name] [--timeout S] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "pause",
        summary: "freeze the guest",
        usage: ["pause [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "resume",
        summary: "unfreeze the guest and fix its clock",
        usage: ["resume [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "sleep",
        summary: "lock Windows, then freeze it as asleep",
        usage: ["sleep [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "wake",
        summary: "resume a sleeping guest",
        usage: ["wake [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "lock",
        summary: "return Windows to its lock screen (sign in again with Enter)",
        usage: ["lock [-i name] [--wait]"],
        options: [WAIT],
        notes: [SERVICE_NOTE],
        more: true,
      },
      {
        name: "cancel",
        summary:
          "end the operation winvm's service runs, before its point of no return",
        usage: ["cancel [-i name] [--id ID]"],
        more: true,
      },
      {
        name: "info",
        summary: "processors, memory, disk, addresses and forwarded ports",
        usage: ["info [-i name] [--json]"],
        notes: [
          "Shows what is running now and what is set for the next start.",
        ],
        more: true,
      },
      {
        name: "clock",
        summary: "fix the guest's clock to match the host",
        usage: ["clock [-i name] [--check]"],
        options: [["--check", "only print the guest-vs-host offset"]],
        more: true,
      },
      {
        name: "watch",
        summary: "turn the idle watcher on in winvm's service (start does too)",
        usage: ["watch [-i name] [--stop | --status]"],
        options: [
          ["--stop", "turn it off until the next start"],
          ["--status", "print its state"],
        ],
        more: true,
      },
      {
        name: "events",
        summary: "the instances' event records: QEMU events and operations",
        usage: [
          "events [-i name] [--json] [--follow] [--since <cursor>]",
          "events --op ID [--follow]",
        ],
        options: [
          ["--follow", "keep following (with --op: wait while it runs)"],
          ["--since <cursor>", "resume after a line's cursor (or start)"],
          [
            "--op ID",
            "one operation: what it printed, then its exit code (name one with --op-id ID)",
          ],
        ],
        more: true,
      },
      {
        name: "reconcile",
        summary: "bring the control service up to this build",
        usage: ["reconcile [-i name]"],
        notes: [
          "Also restarts a missing service and unmounts drives a gone guest left. With no -i it does every instance.",
        ],
        more: true,
      },
      {
        name: "web",
        summary: "run the browser view's local server in the foreground",
        usage: ["web [--port N] [--stop]"],
        more: true,
      },
    ],
  },
  {
    title: "Work in Windows",
    entries: [
      {
        name: "exec",
        summary: "run a command in the guest",
        usage: ["exec [-i name] [--qga] [--timeout S] -- <program> [args...]"],
        options: [
          ["--qga", "go through the QEMU guest agent, not winvm's agent"],
        ],
      },
      {
        name: "terminal",
        summary: "a guest shell in this terminal",
        usage: [
          "terminal [-i name] [--shell pwsh|powershell|cmd] [--cwd PATH]",
          "terminal [-i name] --connect --json",
          "terminal [-i name] --shells [--json]",
        ],
        options: [
          [
            "--connect",
            "print the WebSocket URL and subprotocols for another client",
          ],
          [
            "--shells",
            "which shells the guest has (PowerShell 7 may be missing)",
          ],
        ],
      },
      {
        name: "put",
        summary: "copy a file or folder into the guest",
        usage: ["put [-i name] <host path> <guest path>"],
      },
      {
        name: "get",
        summary: "copy a file or folder out of the guest",
        usage: ["get [-i name] <guest path> <host path>"],
      },
      {
        name: "files",
        summary: "the guest's C:\\ and home folder in Finder",
        usage: [
          "files open [-i name] [c|home] [--path GUEST_PATH]",
          "files mount|unmount [-i name] [c|home]",
          "files remount [-i name]",
          "files status [-i name] [--json]",
        ],
        commands: [
          [
            "open",
            "mount if needed, then show it in Finder (--path: a folder in it)",
          ],
          ["mount", "mount it (both when neither is named)"],
          ["unmount", "take it down"],
          [
            "remount",
            "mount again what a command took down; exits 1 if nothing was waiting",
          ],
          ["status", "what is mounted"],
        ],
        notes: ["Mounted on ~/winvm/<name>/{C,Home}."],
      },
      {
        name: "launch",
        summary: "start a program on the guest's desktop, detached",
        usage: ["launch [-i name] -- <program> [args]"],
        more: true,
      },
      {
        name: "agent",
        summary: "the in-guest agent behind fast exec, files and GUI",
        usage: [
          "agent [-i name] install",
          "agent [-i name] status [--json]",
          "agent [-i name] connect [--json]",
        ],
        commands: [
          ["install", "install it in the guest"],
          ["status", "whether it is installed and answering"],
          ["connect", "update it if need be, then print its address and token"],
        ],
        more: true,
      },
      {
        name: "dir",
        summary: "list a guest folder (default: the Desktop)",
        usage: ["dir [-i name] [path] [--all] [--places] [--json]"],
        options: [
          ["--all", "hidden files too"],
          ["--places", "the known folders"],
        ],
        more: true,
      },
      {
        name: "mkdir",
        summary: "make a folder in the guest",
        usage: ["mkdir [-i name] <guest path> [--json]"],
        more: true,
      },
      {
        name: "mv",
        summary: "rename, or move into the folder <to>; replaces nothing",
        usage: ["mv [-i name] <from> <to> [--json]"],
        more: true,
      },
      {
        name: "cp",
        summary: "copy a file or folder within the guest; replaces nothing",
        usage: ["cp [-i name] <from> <to> [--json]"],
        more: true,
      },
      {
        name: "rm",
        summary: "move guest files to the Recycle Bin",
        usage: ["rm [-i name] <guest path>... [--permanently] [--json]"],
        options: [["--permanently", "delete them for good"]],
        more: true,
      },
      {
        name: "share",
        summary: "the Mac folder Windows sees as a drive (default Z:)",
        usage: [
          "share [-i name] [status] [--json]",
          "share [-i name] set PATH [--letter Z] [--readonly]",
          "share [-i name] clear",
          "share [-i name] install [--restart]",
        ],
        commands: [
          ["status", "the folder and drive letter"],
          ["set", "share PATH; takes effect at the next start"],
          ["clear", "stop sharing; takes effect at the next start"],
          ["install", "set up Windows' side once (restarts Windows)"],
        ],
        more: true,
      },
    ],
  },
  {
    title: "Saves and snapshots",
    entries: [
      {
        name: "save",
        summary: "save the running guest to files",
        usage: ["save [-i name] [name] [--fast | --format zstd|mapped|raw]"],
        options: [
          ["--format", "zstd (compressed, the default), mapped or raw"],
          ["--fast", "the same as --format mapped"],
          WAIT,
        ],
      },
      {
        name: "load",
        summary: "load a save, running or stopped (default: newest)",
        usage: ["load [-i name] [name] [--no-watch]"],
        notes: [
          "Loading into a stopped instance starts the idle watcher, like start.",
        ],
      },
      {
        name: "list saves",
        aliases: ["list save"],
        summary: "saves: kind, format, protection, size, compatibility",
        usage: ["list saves [-i name] [--json]"],
      },
      {
        name: "rewind",
        summary: "put the guest back to a snapshot or save",
        usage: ["rewind [-i name] [tag] [--no-watch]"],
        notes: [
          "Uses snapshot <tag> (default fresh), else the save of that name (default: the automatic baseline).",
        ],
      },
      {
        name: "snapshot",
        summary: "capture the running guest, RAM and all",
        usage: ["snapshot [-i name] [tag] [--delete]"],
        options: [["--delete", "remove that snapshot instead"]],
        more: true,
      },
      {
        name: "list snapshots",
        aliases: ["list snapshot"],
        summary: "an instance's snapshots",
        usage: ["list snapshots [-i name]"],
        more: true,
      },
      {
        name: "golden",
        summary: "a settled mapped-ram save you can reset to in about a second",
        usage: ["golden create|reset [-i name] [--name golden]"],
        more: true,
      },
      {
        name: "show save",
        summary: "a save's note and its folder, as an absolute path",
        usage: ["show save [-i name] <save> [--json]"],
        more: true,
      },
      {
        name: "edit save",
        summary: "set a save's note",
        usage: [
          "edit save [-i name] <save> [--title T] [--text TEXT|-] [--tags a,b,c] [--clear] [--json]",
        ],
        options: [
          ["--text -", "read the note from stdin"],
          ["--text=<md>", "the safe form when the text may start with -"],
        ],
        more: true,
      },
      {
        name: "protect save",
        aliases: ["unprotect save"],
        summary: "keep a save from being reclaimed or replaced",
        usage: [
          "protect save [-i name] <save> [--json]",
          "unprotect save [-i name] <save> [--json]",
        ],
        more: true,
      },
      {
        name: "delete save",
        summary: "delete a save and its note",
        usage: ["delete save [-i name] <save> [--force]"],
        options: [["--force", "even a protected one"]],
        more: true,
      },
    ],
  },
  {
    title: "Screen and input",
    entries: [
      {
        name: "screenshot",
        summary: "save the screen (default: <instance>/screenshots/)",
        usage: ["screenshot [-i name] [file.png]"],
      },
      {
        name: "type",
        summary: "type text into the guest (US layout)",
        usage: ['type [-i name] "text"'],
      },
      {
        name: "key",
        summary: "press keys, e.g. ctrl-alt-delete, win-r, enter, f5",
        usage: ["key [-i name] <combo>..."],
      },
      {
        name: "click",
        summary: "click at screenshot pixels, or on text on the screen",
        usage: [
          "click [-i name] <x> <y> [--right|--middle] [--double]",
          "click [-i name] --text TEXT [--wait S]",
        ],
        options: [["--text", "OCR the screen and click the middle of TEXT"]],
      },
      {
        name: "move",
        summary: "move the pointer",
        usage: ["move [-i name] <x> <y>"],
        more: true,
      },
      {
        name: "scroll",
        summary: "scroll n wheel notches; positive is down",
        usage: ["scroll [-i name] <n>", "scroll [-i name] up|down [n]"],
        more: true,
      },
      {
        name: "ocr",
        summary: "the screen's text and boxes (macOS Vision)",
        usage: [
          "ocr [-i name] [--find TEXT] [--wait S] [--fast] [--json] [--image f.png]",
        ],
        more: true,
      },
      {
        name: "toasts",
        summary: "notifications apps raised",
        usage: [
          "toasts [-i name] [--since T] [--app A] [--find TEXT] [--wait S] [--json]",
        ],
        options: [["--since T", "an ISO time, or 90s/5m/2h ago"]],
        more: true,
      },
      {
        name: "display",
        summary: "resize the running screen live",
        usage: [
          "display [-i name] [WxH] [--scale PCT]",
          "display [-i name] virtio-gpu|ramfb",
        ],
        notes: [
          "virtio-gpu or ramfb sets a stopped instance's cold-boot display device. New file saves restore on the display they were taken on.",
        ],
        more: true,
      },
      {
        name: "ui",
        summary: "find and click windows, controls and the tray",
        usage: ["ui [-i name] <verb> [selector]"],
        notes: ["Run `winvm ui help` for its verbs, selectors and options."],
        more: true,
      },
      {
        name: "webview",
        summary: "drive WebView2 windows over DevTools",
        usage: [
          "webview [-i name] enable|disable <exe>",
          "webview [-i name] targets | eval <js> | click|wait|text <selector>",
        ],
        notes: ["Run `winvm webview` for every subcommand and its options."],
        more: true,
      },
    ],
  },
  {
    title: "Automation and AI",
    entries: [
      {
        name: "mcp",
        summary: "your VMs as one MCP server for Claude",
        usage: [
          "mcp",
          "mcp serve -i name [--port 4241]",
          "mcp install|uninstall claude-code|claude-desktop [--json]",
          "mcp migrate [--json]",
          "mcp status [--json]",
        ],
        commands: [
          [
            "(none)",
            "the MCP server on stdio for every VM (what Claude starts)",
          ],
          ["serve", "Streamable HTTP on 127.0.0.1, for one VM"],
          ["install", "add it to Claude Code or Claude Desktop"],
          ["uninstall", "take it out again"],
          ["migrate", "replace old winvm-<name> servers with winvm"],
          ["status", "whether Claude Code and Claude Desktop have it"],
        ],
        notes: [
          "Each VM's MCP level (winvm agents) decides which tools work there; every VM starts off. migrate only runs from an installed release of the winvm app.",
        ],
      },
      {
        name: "cua",
        aliases: ["cua-serve"],
        summary: "Claude computer use: an endpoint, or an agent loop",
        usage: [
          "cua serve [-i name] [--port N] [--size WxH]",
          'cua run [-i name] "<task>" [--model M] [--max-steps N] [--effort low|medium|high|xhigh|max] [--size WxH] [--extras] [--base-url URL] [--shots DIR]',
        ],
        commands: [
          ["serve", "a computer-use endpoint on 127.0.0.1 (bearer token)"],
          ["run", "a computer-use agent loop that works on <task>"],
        ],
        notes: [
          "Needs the VM's cua level (winvm agents) to be on: serve and run won't start while it's off, and each action is checked against it.",
        ],
      },
      {
        name: "run",
        summary: "run CI jobs, each from a golden save",
        usage: [
          "run <job.yml>... [-i name] [--golden NAME] [--keep] [--junit f] [--json f] [--artifacts dir] [--pool N] [--pool-prefix ci]",
        ],
        options: [["--pool N", "on N instances at once (ci-1 … ci-N)"]],
        notes: ['The instance defaults to "ci".'],
      },
      {
        name: "test",
        summary: "run every *.yml in a directory, in order",
        usage: ["test <dir>... [run's flags]"],
        more: true,
      },
      {
        name: "smoke",
        summary: "check the guest runs a program at the version you expect",
        usage: [
          "smoke [-i name] [--expect <v> | --expect-file <path>] [--probe <exe>]",
        ],
        more: true,
      },
    ],
  },
  {
    title: "Manage",
    entries: [
      {
        name: "list",
        summary: "images and instances, with disk usage",
        usage: ["list [--json]"],
        options: [["--json", "names only"]],
      },
      {
        name: "config",
        summary: "an instance's settings, such as CPUs and memory",
        usage: [
          "config [-i name] [key=value ...] [--json]",
          "config [-i name] cpus=N memory=8G",
        ],
        options: [["--json", "the instance's settings as one JSON object"]],
        notes: [
          "Keys cover autosave, stow, watch, the app's title, cpus and memory. With no key=value it prints them. cpus and memory apply from the next time Windows starts.",
        ],
      },
      {
        name: "destroy",
        summary: "remove the instance and its saves",
        usage: ["destroy [-i name] [--keep-saves]"],
      },
      {
        name: "reset",
        summary: "discard changes, back to the base image",
        usage: ["reset [-i name]"],
        more: true,
      },
      {
        name: "note",
        summary: "what you have jotted about a machine; bare prints it",
        usage: ["note [-i name] [--text TEXT|-] [--clear] [--json]"],
        more: true,
      },
      {
        name: "settings",
        summary: "your own settings, for every instance (viewer.pauseOverlay)",
        usage: [
          "settings [key=value ...] [--json]",
          "settings --section NAME [--set JSON]",
        ],
        options: [
          ["--section", "one part the app keeps there (checkpoints), as JSON"],
        ],
        notes: [
          "Kept in $XDG_CONFIG_HOME/winvm/settings.json (default ~/.config/winvm).",
        ],
        more: true,
      },
      {
        name: "agents",
        summary: "what agents may do in a VM; can only narrow it",
        usage: [
          "agents [-i name] [mcp=LEVEL] [cua=LEVEL] [--json]",
          "agents --policy",
          "agents --check=JSON",
        ],
        options: [
          ["--policy", "every layer as JSON, with what each VM may use"],
          [
            "--check",
            "check a proposed agents section; says what it allows beyond today's",
          ],
        ],
        notes: [
          "LEVEL is off, observe, interact or full. Everything starts off. Without -i it shows or narrows the levels for every VM; -i narrows one VM.",
          "Allowing more is done in the winvm app. Mac files are limited to ~/winvm-transfer/<name> unless you allow other folders there.",
        ],
        more: true,
      },
      {
        name: "rmi",
        summary: "remove a base image (undoes its read-only seal)",
        usage: ["rmi <image> [--force]"],
        more: true,
      },
      {
        name: "prune",
        summary: "drop leftover build scratch instances, and cached media",
        usage: ["prune [--media]"],
        more: true,
      },
      {
        name: "serve",
        summary:
          "run an instance's control service in the foreground (the app starts it)",
        usage: ["serve [-i name]"],
        more: true,
      },
      {
        name: "media",
        summary: "the managed Windows ISO download, as JSON (for the app)",
        usage: ["media status|finish"],
        more: true,
      },
    ],
  },
]

const ENVIRONMENT: Pairs = [
  ["WINVM_HOME", "state (default ~/.local/state/winvm)"],
  ["WINVM_ISO", "the ISO for build (else asked once, then remembered)"],
  ["WINVM_INSTANCE", 'the instance, like -i (default "default")'],
  ["WINVM_IMAGE", 'the image, like --image (default "win11-arm64")'],
  ["NO_COLOR", "plain help text"],
]

const ENTRIES = GROUPS.flatMap((g) => g.entries)

const keysOf = (e: Entry): readonly string[] => [e.name, ...(e.aliases ?? [])]

export function findEntry(words: readonly string[]): Entry | null {
  const [verb, object] = words
  if (verb === undefined) return null
  const tries =
    object === undefined
      ? [verb]
      : [`${verb} ${object}`, `${verb} ${object.replace(/s$/, "")}s`, verb]
  for (const t of tries) {
    const hit = ENTRIES.find((e) => keysOf(e).includes(t))
    if (hit !== undefined) return hit
  }
  return (
    ENTRIES.find((e) => keysOf(e).some((k) => k.startsWith(`${verb} `))) ?? null
  )
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i]
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (cur[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    prev = cur
  }
  return prev[b.length] ?? 0
}

export function suggest(word: string): string | null {
  let best: { name: string; d: number } | null = null
  for (const name of ENTRIES.flatMap(keysOf)) {
    const verb = name.split(" ")[0] ?? name
    const d =
      verb.startsWith(word) && word.length >= 2 ? 1 : distance(word, verb)
    const near = word.length <= 3 ? 1 : 2
    if (d <= near && (best === null || d < best.d)) best = { name: verb, d }
  }
  return best?.name ?? null
}

export function unknownCommand(word: string): string {
  const close = suggest(word)
  const hint = close === null ? "" : ` Did you mean "${close}"?`
  return `::error::unknown command "${word}".${hint} Run \`winvm help\` to see the commands.`
}

export interface Style {
  readonly width: number
  readonly color: boolean
}

export function styleFor(
  stream: { readonly isTTY?: boolean; readonly columns?: number },
  env: Readonly<Record<string, string | undefined>> = process.env,
): Style {
  const tty = stream.isTTY === true
  const asked = Number(env.COLUMNS)
  const columns = tty
    ? (stream.columns ?? 80)
    : Number.isInteger(asked) && asked > 0
      ? asked
      : 80
  return {
    width: Math.min(Math.max(columns, 40), 100),
    color: tty && (env.NO_COLOR ?? "") === "" && env.TERM !== "dumb",
  }
}

type Paint = "bold" | "dim" | "cyan"

const paint = (s: Style, how: Paint, text: string): string =>
  s.color ? styleText(how, text, { validateStream: false }) : text

const pad = (n: number): string => " ".repeat(n)

function prose(text: string, indent: number, width: number): string[] {
  return Bun.wrapAnsi(text, Math.max(width - indent, 20), { hard: true })
    .split("\n")
    .map((line) => pad(indent) + line)
}

function usageWords(form: string): string[] {
  const words: string[] = []
  let word = ""
  let depth = 0
  for (const ch of form) {
    if (ch === " " && depth === 0) {
      if (word !== "") words.push(word)
      word = ""
      continue
    }
    if (ch === "[") depth += 1
    else if (ch === "]") depth -= 1
    word += ch
  }
  if (word !== "") words.push(word)
  return words
}

function usage(form: string, indent: number, s: Style): string[] {
  const lines: string[] = []
  let line = ""
  const hang = indent + 4
  const words = usageWords(`winvm ${form}`).flatMap((w) =>
    Bun.stringWidth(w) > s.width - hang ? w.split(" ") : [w],
  )
  for (const word of words) {
    const room = s.width - (lines.length === 0 ? indent : hang)
    if (
      line !== "" &&
      Bun.stringWidth(line) + 1 + Bun.stringWidth(word) > room
    ) {
      lines.push(line)
      line = word
    } else line = line === "" ? word : `${line} ${word}`
  }
  if (line !== "") lines.push(line)
  return lines.map((l, i) => pad(i === 0 ? indent : hang) + l)
}

const MAX_LABEL = 22

const labelWidthOf = (rows: Pairs): number =>
  Math.max(
    0,
    ...rows
      .map(([label]) => Bun.stringWidth(label))
      .filter((w) => w <= MAX_LABEL),
  )

function table(
  rows: Pairs,
  indent: number,
  s: Style,
  how: Paint,
  labelWidth = labelWidthOf(rows),
): string[] {
  const textAt = indent + labelWidth + 3
  const twoColumns = s.width - textAt >= 28
  const out: string[] = []
  for (const [label, text] of rows) {
    const w = Bun.stringWidth(label)
    if (twoColumns && w <= MAX_LABEL) {
      const [first = "", ...rest] = prose(text, textAt, s.width)
      out.push(
        pad(indent) +
          paint(s, how, label) +
          pad(labelWidth - w + 3) +
          first.slice(textAt),
        ...rest,
      )
    } else {
      out.push(
        pad(indent) + paint(s, how, label),
        ...prose(text, indent + 4, s.width),
      )
    }
  }
  return out
}

function overview(s: Style, all: boolean): string {
  const lines = [
    ...prose(
      `${paint(s, "bold", "winvm")} — a scriptable Windows 11 VM on this Mac`,
      0,
      s.width,
    ),
    "",
    ...prose(
      `${paint(s, "bold", "Usage:")} winvm <command> [-i name] [options]`,
      0,
      s.width,
    ),
  ]
  const shown = (g: Group): Pairs =>
    g.entries
      .filter((e) => all || e.more !== true)
      .map((e) => [e.name, e.summary])
  const labelWidth = labelWidthOf(GROUPS.flatMap(shown))
  for (const group of GROUPS) {
    lines.push("", paint(s, "bold", group.title))
    lines.push(...table(shown(group), 2, s, "cyan", labelWidth))
    const hidden = group.entries.filter((e) => !all && e.more === true)
    if (hidden.length > 0) {
      const names = hidden.map((e) => e.name).join(", ")
      const [first = "", ...rest] = prose(names, 8, s.width)
      lines.push(
        paint(s, "dim", `  also: ${first.trimStart()}`),
        ...rest.map((l) => paint(s, "dim", l)),
      )
    }
  }
  if (all) {
    lines.push("", paint(s, "bold", "Environment"))
    lines.push(...table(ENVIRONMENT, 2, s, "cyan"))
  }
  const more = ENTRIES.filter((e) => e.more === true).length
  lines.push(
    "",
    ...prose(
      '-i NAME picks the instance for most commands (default "default", or $WINVM_INSTANCE).',
      0,
      s.width,
    ),
    "",
    ...table(
      [
        ["winvm help <command>", "a command's options and details"],
        ...(all
          ? []
          : ([
              [
                "winvm help --all",
                `every command (${String(more)} more) and the environment`,
              ],
            ] as const)),
      ],
      0,
      s,
      "cyan",
    ),
  )
  return lines.join("\n")
}

function page(e: Entry, s: Style): string {
  const lines = prose(
    `${paint(s, "bold", `winvm ${e.name}`)} — ${e.summary}`,
    0,
    s.width,
  )
  lines.push("", paint(s, "bold", "Usage"))
  for (const form of e.usage) lines.push(...usage(form, 2, s))
  if (e.commands !== undefined) {
    lines.push("", paint(s, "bold", "Commands"))
    lines.push(...table(e.commands, 2, s, "cyan"))
  }
  if (e.options !== undefined) {
    lines.push("", paint(s, "bold", "Options"))
    lines.push(...table(e.options, 2, s, "cyan"))
  }
  for (const note of e.notes ?? []) lines.push("", ...prose(note, 0, s.width))
  return lines.join("\n")
}

export function render(
  words: readonly string[],
  all: boolean,
  s: Style,
): string | null {
  if (words.length === 0) return overview(s, all)
  const e = findEntry(words)
  return e === null ? null : page(e, s)
}

export function helpCmd(words: readonly string[], all: boolean): number {
  const text = render(words, all, styleFor(process.stdout))
  if (text === null) {
    console.error(unknownCommand(words[0] ?? ""))
    return 2
  }
  console.log(text)
  return 0
}
