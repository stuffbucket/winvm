import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { CUA_EXTRAS, MCP_TOOLS, type McpTool } from "../src/agentnames"
import {
  agentsCmd,
  authorize,
  check,
  forgetAgents,
  LEVELS,
  type Level,
  loadPolicy,
  macAccess,
  type Op,
  type Policy,
  parsePolicy,
  REQUIRES,
  type Widening,
  widenings,
} from "../src/agentpolicy"
import { parseArgs } from "../src/args"
import { ACTIONS } from "../src/cua"
import { EXTRA_TOOLS } from "../src/cuacmds"
import { TOOLS } from "../src/mcp"
import { SETTING_DEFAULTS, settingsCmd, settingsPath } from "../src/settings"

let dir = ""
let env: Record<string, string> = {}
const HOME = "/Users/tester"

beforeEach(() => {
  dir = mkdtempSync(resolve(tmpdir(), "winvm-agentpolicy-"))
  env = { HOME, XDG_CONFIG_HOME: dir }
})

afterEach(() => {
  if (dir.startsWith(resolve(tmpdir(), "winvm-agentpolicy-")))
    rmSync(dir, { recursive: true, force: true })
})

function writeRaw(text: string): void {
  mkdirSync(resolve(dir, "winvm"), { recursive: true })
  writeFileSync(settingsPath(env), text)
}

function writeAgents(agents: unknown): void {
  writeRaw(JSON.stringify({ "viewer.pauseOverlay": false, agents }))
}

const saved = (): Record<string, unknown> =>
  JSON.parse(readFileSync(settingsPath(env), "utf8")) as Record<string, unknown>

const allowed = (iface: "mcp" | "cua", instance: string, action: string) =>
  authorize(iface, instance, action, env).allowed

function cli(argv: readonly string[]): {
  code: number
  out: string
  err: string
} {
  const log = spyOn(console, "log").mockImplementation(() => {})
  const error = spyOn(console, "error").mockImplementation(() => {})
  try {
    const code = agentsCmd(parseArgs(argv), env)
    return {
      code,
      out: log.mock.calls.map((c) => c.join(" ")).join("\n"),
      err: error.mock.calls.map((c) => c.join(" ")).join("\n"),
    }
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
}

describe("agent levels", () => {
  it("are off for every instance and interface when nothing is configured", () => {
    for (const tool of Object.keys(REQUIRES.mcp))
      expect(allowed("mcp", "test", tool)).toBe(false)
    for (const action of Object.keys(REQUIRES.cua))
      expect(allowed("cua", "default", action)).toBe(false)
    const d = authorize("mcp", "test", "screenshot", env)
    expect(d.allowed ? "" : d.reason).toContain("access is off")
  })

  it("cascade built-in, then winvm-wide, then the instance", () => {
    writeAgents({
      winvm: { mcp: "observe", cua: "interact" },
      instances: { test: { mcp: "full" }, quiet: { cua: "off" } },
    })
    expect(allowed("mcp", "other", "screenshot")).toBe(true)
    expect(allowed("mcp", "other", "click")).toBe(false)
    expect(allowed("mcp", "test", "run")).toBe(true)
    expect(allowed("cua", "test", "left_click")).toBe(true)
    expect(allowed("cua", "quiet", "screenshot")).toBe(false)
    expect(allowed("mcp", "quiet", "find_text")).toBe(true)
  })

  it("keep the instance named default apart from the winvm-wide layer", () => {
    writeAgents({ instances: { default: { mcp: "full" } } })
    expect(allowed("mcp", "default", "run")).toBe(true)
    expect(allowed("mcp", "other", "screenshot")).toBe(false)
  })

  it("grow monotonically from observe to full", () => {
    for (const iface of ["mcp", "cua"] as const) {
      const table: Readonly<Record<string, Level>> = REQUIRES[iface]
      for (const [action, needs] of Object.entries(table))
        for (const level of LEVELS) {
          writeAgents({ winvm: { [iface]: level } })
          expect(allowed(iface, "test", action)).toBe(
            LEVELS.indexOf(level) >= LEVELS.indexOf(needs),
          )
        }
    }
  })

  it("deny names they don't know, including prototype keys", () => {
    writeAgents({ winvm: { mcp: "full", cua: "full" } })
    for (const name of ["constructor", "toString", "rm_rf", ""])
      expect(allowed("mcp", "test", name)).toBe(false)
    expect(allowed("cua", "test", "run")).toBe(false)
    expect(allowed("mcp", "../x", "screenshot")).toBe(false)
  })

  it("apply edits to the file on the next call", () => {
    writeAgents({ winvm: { mcp: "observe" } })
    expect(allowed("mcp", "test", "screenshot")).toBe(true)
    writeAgents({ winvm: { mcp: "off" } })
    expect(allowed("mcp", "test", "screenshot")).toBe(false)
  })
})

describe("REQUIRES", () => {
  it("covers exactly the MCP tools and cua actions winvm serves", () => {
    expect(Object.keys(REQUIRES.mcp).sort()).toEqual(
      TOOLS.map((t) => t.name).sort(),
    )
    expect([...MCP_TOOLS].sort()).toEqual(TOOLS.map((t) => t.name).sort())
    expect(EXTRA_TOOLS.map((t) => t.name).sort()).toEqual(
      [...CUA_EXTRAS].sort(),
    )
    expect(Object.keys(REQUIRES.cua).sort()).toEqual(
      [...ACTIONS, ...CUA_EXTRAS, "info"].sort(),
    )
  })

  it("is checked by the compiler for missing tools", () => {
    const partial = { screenshot: "observe" } as const
    // @ts-expect-error a table missing tools must not type-check
    const table: Readonly<Record<McpTool, Level>> = partial
    expect(table).toBeDefined()
  })
})

describe("a malformed policy", () => {
  it("turns everything off and names the file", () => {
    writeRaw("{ not json")
    const d = authorize("mcp", "test", "screenshot", env)
    expect(d.allowed).toBe(false)
    expect(d.allowed ? "" : d.reason).toContain(settingsPath(env))
    expect(
      macAccess("test", "~/winvm-transfer/test/a", "read", env).allowed,
    ).toBe(false)
  })

  it("includes a bad value anywhere, even one that would narrow", () => {
    for (const agents of [
      { winvm: { mcp: "everything" } },
      { winvm: { mcp: "full" }, instances: { test: { cua: "sometimes" } } },
      { winvm: { mcp: "full", folders: [{ path: "~/.ssh", ops: ["read"] }] } },
      { winvm: { mcp: "full" }, instance: {} },
      { winvm: { mcp: "full" }, instances: { "bad/name": {} } },
      { winvm: { mcp: "full", folders: [{ path: "~/x/../.ssh", ops: [] }] } },
    ]) {
      writeAgents(agents)
      const loaded = loadPolicy(env)
      expect(loaded.error).toContain(settingsPath(env))
      expect(allowed("mcp", "test", "screenshot")).toBe(false)
    }
  })
})

describe("Mac folders", () => {
  it("default to one transfer folder per VM", () => {
    const m = macAccess("test", "~/winvm-transfer/test/a/b.txt", "write", env)
    expect(m).toEqual({
      allowed: true,
      root: `${HOME}/winvm-transfer/test`,
      rule: "transfer",
      relative: "a/b.txt",
      op: "write",
      from: "built-in",
      protectedByMacOS: false,
      protectedFolders: [],
    })
    for (const other of [
      "~/winvm-transfer/other/a",
      "~/winvm-transfer/test2/a",
      "~/winvm-transfer",
      "~/notes.txt",
    ])
      expect(macAccess("test", other, "read", env).allowed).toBe(false)
  })

  it("refuse paths with . or .. parts, or that aren't absolute", () => {
    for (const p of [
      "~/winvm-transfer/test/../../.ssh/id",
      "~/winvm-transfer/test/./a",
      "winvm-transfer/test/a",
      "~/winvm-transfer/test//a",
      "~user/x",
    ])
      expect(macAccess("test", p, "read", env).allowed).toBe(false)
  })

  it("always deny winvm's, Claude's and the system's folders, whatever is allowed", () => {
    env.CLAUDE_CONFIG_DIR = `${HOME}/work/claude-config`
    writeAgents({
      instances: { test: { folders: [{ path: "~", ops: ["read", "write"] }] } },
    })
    expect(macAccess("test", "~/work/report.docx", "write", env).allowed).toBe(
      true,
    )
    for (const p of [
      "~/.ssh/id_ed25519",
      "~/.zshrc",
      "~/work/.git/config",
      "~/.claude/settings.json",
      "~/.claude.json",
      "~/work/claude-config/x",
      "~/Library/LaunchAgents/evil.plist",
      "~/LIBRARY/LaunchAgents/evil.plist",
      "~/Library/Application Support/Claude/config.json",
      "~/.config/winvm/settings.json",
      "~/.local/state/winvm/instances",
      `${dir}/winvm/settings.json`,
      "/etc/hosts",
      "/Library/LaunchDaemons/x.plist",
      "/usr/local/bin/x",
    ]) {
      const m = macAccess("test", p, "write", env)
      expect(m.allowed ? p : m.reason).toContain("always off-limits")
    }
  })

  it("allow macOS-protected folders only for every VM", () => {
    writeAgents({
      instances: {
        test: { folders: [{ path: "~/Downloads", ops: ["read"] }] },
      },
    })
    expect(loadPolicy(env).error).toContain("for every VM")

    writeAgents({
      instances: { test: { folders: [{ path: "~", ops: ["read"] }] } },
    })
    expect(macAccess("test", "~/Downloads/a.zip", "read", env).allowed).toBe(
      false,
    )
    expect(macAccess("test", "~/Music/a.mp3", "read", env).allowed).toBe(true)

    writeAgents({
      winvm: {
        folders: [
          { path: "~/Downloads", ops: ["read"] },
          {
            path: "~/Library/Mobile Documents/com~apple~CloudDocs",
            ops: ["read"],
          },
        ],
      },
    })
    const m = macAccess("test", "~/Downloads/a.zip", "read", env)
    expect(m.allowed && m.protectedByMacOS).toBe(true)
    expect(m.allowed && m.protectedFolders).toEqual(["~/Downloads"])
    expect(
      macAccess(
        "test",
        "~/Library/Mobile Documents/com~apple~CloudDocs/a.txt",
        "read",
        env,
      ).allowed,
    ).toBe(true)
    expect(macAccess("test", "~/Downloads/a.zip", "write", env).allowed).toBe(
      false,
    )
  })

  it("let the most specific folder win, the instance on a tie", () => {
    writeAgents({
      winvm: {
        folders: [
          { path: "~/work", ops: ["read", "write"] },
          { path: "~/shared", ops: ["read"] },
        ],
      },
      instances: {
        test: {
          folders: [
            { path: "~/work/secret", ops: [] },
            { path: "~/shared", ops: ["read", "write"] },
            { path: "~/winvm-transfer/test", ops: ["read"] },
          ],
        },
      },
    })
    expect(macAccess("test", "~/work/a", "write", env).allowed).toBe(true)
    expect(macAccess("test", "~/work/secret/a", "read", env).allowed).toBe(
      false,
    )
    expect(macAccess("test", "~/shared/a", "write", env).allowed).toBe(true)
    expect(macAccess("other", "~/shared/a", "write", env).allowed).toBe(false)
    expect(
      macAccess("test", "~/winvm-transfer/test/a", "write", env).allowed,
    ).toBe(false)
  })
})

describe("check", () => {
  it("decides the level, then the Mac path a copy tool names", () => {
    writeAgents({ instances: { test: { mcp: "full" } } })
    const ok = check(
      "mcp",
      "test",
      "copy_from_windows",
      { windows_path: "C:\\a.txt", mac_path: "~/winvm-transfer/test/a.txt" },
      env,
    )
    expect(ok.allowed && ok.mac?.root).toBe(`${HOME}/winvm-transfer/test`)
    const bad = check(
      "mcp",
      "test",
      "copy_to_windows",
      { mac_path: "~/.ssh/id_ed25519", windows_path: "C:\\k" },
      env,
    )
    expect(bad.allowed).toBe(false)
    expect(check("mcp", "test", "copy_to_windows", {}, env).allowed).toBe(false)
    const shot = check("mcp", "test", "screenshot", {}, env)
    expect(shot.allowed && shot.mac).toBeNull()
    expect(check("mcp", "other", "screenshot", {}, env).allowed).toBe(false)
  })
})

describe("winvm agents", () => {
  it("narrows the winvm-wide layer without -i, ignoring WINVM_INSTANCE", () => {
    writeAgents({
      winvm: { mcp: "full", cua: "full" },
      instances: { default: { mcp: "full" } },
    })
    const prev = process.env.WINVM_INSTANCE
    process.env.WINVM_INSTANCE = "default"
    try {
      expect(cli(["mcp=observe"]).code).toBe(0)
    } finally {
      if (prev === undefined) delete process.env.WINVM_INSTANCE
      else process.env.WINVM_INSTANCE = prev
    }
    expect(saved()).toEqual({
      "viewer.pauseOverlay": false,
      agents: {
        winvm: { mcp: "observe", cua: "full" },
        instances: { default: { mcp: "full" } },
      },
    })
  })

  it("narrows one instance with -i", () => {
    writeAgents({ winvm: { mcp: "full" } })
    const r = cli(["-i", "test", "mcp=interact", "cua=off", "--json"])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out)).toMatchObject({
      mcp: { level: "interact", from: "instance" },
    })
    expect(allowed("mcp", "test", "run")).toBe(false)
    expect(allowed("mcp", "test", "click")).toBe(true)
    expect(allowed("mcp", "other", "run")).toBe(true)
  })

  it("refuses to widen, and writes nothing", () => {
    writeAgents({ winvm: { mcp: "observe" } })
    const before = readFileSync(settingsPath(env), "utf8")
    for (const argv of [
      ["mcp=interact"],
      ["-i", "test", "mcp=full"],
      ["-i", "test", "cua=observe", "mcp=off"],
    ]) {
      const r = cli(argv)
      expect(r.code).toBe(1)
      expect(r.err).toContain("winvm app")
    }
    expect(readFileSync(settingsPath(env), "utf8")).toBe(before)
  })

  it("rejects bad words and won't write over a malformed policy", () => {
    expect(cli(["mcp=everything"]).code).toBe(2)
    expect(cli(["run=full"]).code).toBe(2)
    expect(cli(["-i", "../x"]).code).toBe(2)
    writeAgents({ winvm: { mcp: "nope" } })
    const r = cli(["mcp=off"])
    expect(r.code).toBe(1)
    expect(r.err).toContain(settingsPath(env))
  })

  it("shows the effective levels and folders", () => {
    writeAgents({ winvm: { mcp: "observe" } })
    const r = cli(["-i", "test"])
    expect(r.code).toBe(0)
    expect(r.out).toContain("mcp=observe  (set for every VM)")
    expect(r.out).toContain("cua=off  (built in)")
    expect(r.out).toContain("~/winvm-transfer/test  read, write")
  })

  it("checks a proposed policy without writing it", () => {
    writeAgents({ winvm: { mcp: "observe" } })
    const before = readFileSync(settingsPath(env), "utf8")
    const ok = cli([
      `--check=${JSON.stringify({ winvm: { cua: "full", folders: [{ path: "~/Downloads", ops: ["read"] }] }, instances: { test: {} } })}`,
    ])
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.out)).toMatchObject({
      levels: LEVELS,
      agents: {
        winvm: {
          cua: "full",
          folders: [{ path: "~/Downloads", ops: ["read"] }],
        },
      },
      error: null,
      widens: [
        { kind: "level", iface: "cua", scope: null, from: "off", to: "full" },
        { kind: "folder", scope: null, path: "~/Downloads", op: "read" },
      ],
    })
    const narrower = cli([`--check=${JSON.stringify(null)}`])
    expect(JSON.parse(narrower.out)).toMatchObject({ agents: null, widens: [] })
    const denied = cli([
      `--check=${JSON.stringify({ winvm: { folders: [{ path: "~/.ssh", ops: ["read"] }] } })}`,
    ])
    expect(denied.code).toBe(1)
    expect(denied.err).toContain("always off-limits")
    expect(
      cli([
        `--check=${JSON.stringify({ instances: { test: { folders: [{ path: "~/Downloads", ops: ["read"] }] } } })}`,
      ]).err,
    ).toContain("only be allowed for every VM")
    expect(cli(["--check=nope"]).code).toBe(2)
    expect(readFileSync(settingsPath(env), "utf8")).toBe(before)
  })

  it("reads every layer with the VMs it names, or says why it can't", () => {
    writeAgents({ instances: { test: { mcp: "observe" } } })
    const read = cli(["--policy"])
    expect(read.code).toBe(0)
    const view = JSON.parse(read.out) as {
      vms: { name: string; transfer: string }[]
    }
    expect(view).toMatchObject({
      levels: LEVELS,
      agents: { instances: { test: { mcp: "observe" } } },
      error: null,
      widens: [],
    })
    expect(view.vms).toContainEqual({
      name: "test",
      transfer: "~/winvm-transfer/test",
    })
    writeAgents({ winvm: { mcp: "everything" } })
    const bad = JSON.parse(cli(["--policy"]).out) as {
      agents: unknown
      error: string
    }
    expect(bad.agents).toBeNull()
    expect(bad.error).toContain("every agent is off")
  })

  it("isn't bypassed through winvm settings --section", () => {
    const error = spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(
        settingsCmd(
          parseArgs([
            "--section",
            "agents",
            "--set",
            '{"winvm":{"mcp":"full"}}',
          ]),
        ),
      ).toBe(1)
    } finally {
      error.mockRestore()
    }
  })
})

describe("forgetAgents", () => {
  it("drops a destroyed instance's entry and keeps the rest", () => {
    writeAgents({
      winvm: { mcp: "observe" },
      instances: { test: { mcp: "full" }, keep: { cua: "off" } },
    })
    forgetAgents("test", env)
    const kept = {
      winvm: { mcp: "observe" },
      instances: { keep: { cua: "off" } },
    }
    expect(saved().agents).toEqual(kept)
    forgetAgents("missing", env)
    expect(saved().agents).toEqual(kept)
  })
})

interface FixtureCase {
  readonly name: string
  readonly agents: unknown
  readonly valid?: false
  readonly queries?: readonly {
    readonly path: string
    readonly op: Op
    readonly allowed: boolean
    readonly rule?: string
    readonly relative?: string
  }[]
}

const FIXTURES = resolve(import.meta.dir, "fixtures", "agent-policy")

describe("the policy fixtures the keeper shares", () => {
  for (const file of readdirSync(FIXTURES).filter((f) => f.endsWith(".json")))
    for (const c of JSON.parse(
      readFileSync(resolve(FIXTURES, file), "utf8"),
    ) as FixtureCase[])
      it(`${file}: ${c.name}`, () => {
        env = { HOME: "/Users/me", XDG_CONFIG_HOME: dir }
        writeAgents(c.agents)
        const loaded = loadPolicy(env)
        if (c.valid === false) {
          expect(loaded.error).not.toBeNull()
          return
        }
        expect(loaded.error).toBeNull()
        for (const q of c.queries ?? []) {
          const d = macAccess("vm1", q.path, q.op, env)
          const got = d.allowed
            ? { allowed: true, rule: d.rule, relative: d.relative }
            : { allowed: false }
          expect({ query: `${q.op} ${q.path}`, ...got }).toEqual({
            query: `${q.op} ${q.path}`,
            allowed: q.allowed,
            ...(q.allowed ? { rule: q.rule, relative: q.relative } : {}),
          })
        }
      })
})

interface WideningCase {
  readonly name: string
  readonly before: unknown
  readonly after: unknown
  readonly widens: readonly Widening[]
}

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(resolve(import.meta.dir, "fixtures", name), "utf8"),
  )

describe("the widening fixtures the app's Touch ID check shares", () => {
  const policy = (raw: unknown): Policy => {
    const p = parsePolicy(raw, env)
    if (typeof p === "string") throw new Error(p)
    return p
  }
  for (const c of fixture("agent-widening.json") as WideningCase[])
    it(c.name, () => {
      expect(widenings(policy(c.before), policy(c.after))).toEqual(c.widens)
    })
})

it("keeps the settings defaults the app's notifications share", () => {
  expect(SETTING_DEFAULTS).toEqual(fixture("settings-defaults.json"))
})
