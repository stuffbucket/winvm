import "./preload"
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { Launch, Ran } from "../src/mcpcmds"
import {
  bundleVersion,
  codeConfigPath,
  codeInstall,
  codeUninstall,
  desktopInstall,
  desktopUninstall,
  entryMatches,
  findClaude,
  launchFor,
  legacyIn,
  legacyInstance,
  migrateAll,
  migrationSkipped,
  SERVER,
} from "../src/mcpcmds"

const APP = "/Applications/winvm.app/Contents/MacOS/winvm"
const L: Launch = {
  command: APP,
  args: ["mcp"],
  env: {},
  from: "app",
}

let dir = ""
beforeEach(() => {
  dir = realpathSync(mkdtempSync(resolve(tmpdir(), "winvm-mcpcmds-")))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const backups = (): string[] =>
  readdirSync(dir).filter((f) => f.includes(".winvm-backup-"))

describe("the command a client runs", () => {
  it("is the app's own CLI when compiled into the app, else the CLI that runs", () => {
    expect(
      launchFor({
        compiled: true,
        execPath: APP,
        entry: "",
        env: {},
      }),
    ).toEqual(L)
    expect(
      launchFor({
        compiled: true,
        execPath: "/usr/local/bin/winvm-real",
        entry: "",
        env: {},
      }).from,
    ).toBe("cli")
    expect(
      launchFor({
        compiled: false,
        execPath: "/opt/bun",
        entry: "/repo/apps/cli/src/winvm.ts",
        env: {},
      }),
    ).toEqual({
      command: "/opt/bun",
      args: ["/repo/apps/cli/src/winvm.ts", "mcp"],
      env: {},
      from: "source",
    })
  })

  it("carries WINVM_HOME and WINVM_RUNTIME when they are set", () => {
    const l = launchFor({
      compiled: true,
      execPath: APP,
      entry: "",
      env: { WINVM_HOME: "/s/home", WINVM_RUNTIME: "", OTHER: "x" },
    })
    expect(l.env).toEqual({ WINVM_HOME: "/s/home" })
  })

  it("is one server, winvm, for every VM", () => {
    expect(SERVER).toBe("winvm")
  })
})

describe("Claude Desktop's config", () => {
  const original = {
    globalShortcut: "Cmd+Space",
    mcpServers: {
      filesystem: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/x"],
      },
    },
    preferences: { theme: "dark" },
  }

  it("gains the server, keeps everything else, and is backed up first", () => {
    const f = join(dir, "claude_desktop_config.json")
    writeFileSync(f, JSON.stringify(original))
    const r = desktopInstall(f, L, new Date(2026, 9, 28, 3, 4, 5))
    expect(r.changed).toBe(true)
    expect(r.backup).toBe(`${f}.winvm-backup-20261028-030405`)
    expect(JSON.parse(readFileSync(r.backup ?? "", "utf8"))).toEqual(original)
    const now = JSON.parse(readFileSync(f, "utf8")) as typeof original & {
      mcpServers: Record<string, unknown>
    }
    expect(now.globalShortcut).toBe("Cmd+Space")
    expect(now.preferences).toEqual({ theme: "dark" })
    expect(now.mcpServers.filesystem).toEqual(original.mcpServers.filesystem)
    expect(now.mcpServers.winvm).toEqual({
      command: APP,
      args: ["mcp"],
    })
    expect(readdirSync(dir).filter((x) => x.endsWith(".tmp"))).toEqual([])
  })

  it("does nothing the second time, and updates an entry that runs something else", () => {
    const f = join(dir, "claude_desktop_config.json")
    writeFileSync(f, JSON.stringify(original))
    desktopInstall(f, L)
    const after = readFileSync(f, "utf8")
    const again = desktopInstall(f, L)
    expect(again).toEqual({ changed: false, backup: null, removed: [] })
    expect(readFileSync(f, "utf8")).toBe(after)
    expect(backups().length).toBe(1)

    const moved: Launch = {
      ...L,
      command: "/Users/x/winvm",
      env: { WINVM_HOME: "/h" },
    }
    const upd = desktopInstall(f, moved, new Date(2026, 9, 28, 9, 0, 0))
    expect(upd.changed).toBe(true)
    expect(
      (
        JSON.parse(readFileSync(f, "utf8")) as {
          mcpServers: Record<string, unknown>
        }
      ).mcpServers.winvm,
    ).toEqual({
      command: "/Users/x/winvm",
      args: ["mcp"],
      env: { WINVM_HOME: "/h" },
    })
  })

  it("is created when missing (nothing to back up), and the folder is made by Desktop, not us", () => {
    const f = join(dir, "claude_desktop_config.json")
    const r = desktopInstall(f, L)
    expect(r).toEqual({ changed: true, backup: null, removed: [] })
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual({
      mcpServers: {
        winvm: { command: APP, args: ["mcp"] },
      },
    })
  })

  it("keeps the file's mode, and writes through a symlink to its target", () => {
    const real = join(dir, "real.json")
    writeFileSync(real, JSON.stringify(original), { mode: 0o600 })
    const link = join(dir, "claude_desktop_config.json")
    symlinkSync(real, link)
    desktopInstall(link, L)
    expect(statSync(link, { throwIfNoEntry: true }).isFile()).toBe(true)
    expect(existsSync(link)).toBe(true)
    expect(
      (
        JSON.parse(readFileSync(real, "utf8")) as {
          mcpServers: Record<string, unknown>
        }
      ).mcpServers.winvm,
    ).toBeDefined()
    expect(statSync(real).mode & 0o777).toBe(0o600)
    expect(
      readdirSync(dir).some((x) => x.startsWith("real.json.winvm-backup-")),
    ).toBe(true)
  })

  it("leaves a file that isn't valid JSON alone", () => {
    const f = join(dir, "claude_desktop_config.json")
    writeFileSync(f, "{ broken")
    expect(() => desktopInstall(f, L)).toThrow("isn't valid JSON")
    expect(readFileSync(f, "utf8")).toBe("{ broken")
    expect(backups()).toEqual([])
  })

  it("loses only the server on uninstall, and twice is harmless", () => {
    const f = join(dir, "claude_desktop_config.json")
    writeFileSync(f, JSON.stringify(original))
    desktopInstall(f, L)
    const r = desktopUninstall(f)
    expect(r.changed).toBe(true)
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual(original)
    expect(desktopUninstall(f)).toEqual({
      changed: false,
      backup: null,
      removed: [],
    })
    expect(desktopUninstall(join(dir, "missing.json"))).toEqual({
      changed: false,
      backup: null,
      removed: [],
    })
  })
})

function fakeClaude(config: string): {
  run: (argv: readonly string[]) => Ran
  calls: string[][]
} {
  const calls: string[][] = []
  const run = (argv: readonly string[]): Ran => {
    calls.push([...argv])
    const o = existsSync(config)
      ? (JSON.parse(readFileSync(config, "utf8")) as {
          mcpServers?: Record<string, unknown>
        })
      : {}
    const servers = o.mcpServers ?? {}
    if (argv[1] === "add") {
      const name = argv[4] ?? ""
      if (name in servers)
        return {
          code: 1,
          stdout: "",
          stderr: `MCP server ${name} already exists in user config`,
        }
      const dd = argv.indexOf("--")
      const env: Record<string, string> = {}
      for (let i = 5; i < dd; i += 2) {
        const [k, v] = (argv[i + 1] ?? "").split("=")
        env[k ?? ""] = v ?? ""
      }
      servers[name] = {
        type: "stdio",
        command: argv[dd + 1],
        args: argv.slice(dd + 2),
        env,
      }
    } else if (argv[1] === "remove") {
      const name = argv[4] ?? ""
      if (!(name in servers))
        return { code: 1, stdout: "", stderr: "No MCP server" }
      delete servers[name]
    }
    writeFileSync(config, JSON.stringify({ ...o, mcpServers: servers }))
    return { code: 0, stdout: "", stderr: "" }
  }
  return { run, calls }
}

describe("Claude Code", () => {
  it("adds the server in the user scope, once, and replaces one that runs something else", () => {
    const config = join(dir, ".claude.json")
    writeFileSync(
      config,
      JSON.stringify({ userID: "u", mcpServers: { other: { command: "x" } } }),
    )
    const c = fakeClaude(config)
    const withEnv: Launch = { ...L, env: { WINVM_HOME: "/h" } }
    expect(codeInstall(c.run, config, withEnv)).toMatchObject({
      changed: true,
    })
    expect(c.calls).toEqual([
      [
        "mcp",
        "add",
        "-s",
        "user",
        "winvm",
        "-e",
        "WINVM_HOME=/h",
        "--",
        APP,
        "mcp",
      ],
    ])
    expect(codeInstall(c.run, config, withEnv)).toMatchObject({
      changed: false,
    })
    expect(c.calls.length).toBe(1)
    expect(codeInstall(c.run, config, L)).toMatchObject({
      changed: true,
    })
    expect(c.calls.slice(1).map((a) => a[1])).toEqual(["remove", "add"])
    const servers = (
      JSON.parse(readFileSync(config, "utf8")) as {
        mcpServers: Record<string, unknown>
      }
    ).mcpServers
    expect(Object.keys(servers).sort()).toEqual(["other", "winvm"])
    expect(entryMatches(servers.winvm as never, L)).toBe(true)

    expect(codeUninstall(c.run, config)).toMatchObject({
      changed: true,
    })
    expect(codeUninstall(c.run, config)).toMatchObject({
      changed: false,
    })
  })

  it("surfaces what claude said when it fails", () => {
    const config = join(dir, ".claude.json")
    const run = (): Ran => ({ code: 1, stdout: "", stderr: "nope\n" })
    expect(() => codeInstall(run, config, L)).toThrow(
      "claude mcp add failed: nope",
    )
  })

  it("finds claude where its installers put it, and reads the config CLAUDE_CONFIG_DIR names", () => {
    const at = new Set(["/Users/x/.local/bin/claude"])
    expect(
      findClaude({ HOME: "/Users/x", PATH: "/usr/bin:/bin" }, (p) => at.has(p)),
    ).toBe("/Users/x/.local/bin/claude")
    expect(
      findClaude({ HOME: "/Users/y", PATH: "/usr/bin" }, (p) => at.has(p)),
    ).toBeNull()
    expect(findClaude({ WINVM_CLAUDE: "/c/claude" }, () => true)).toBe(
      "/c/claude",
    )
    expect(codeConfigPath({ HOME: "/Users/x" })).toBe("/Users/x/.claude.json")
    expect(
      codeConfigPath({ HOME: "/Users/x", CLAUDE_CONFIG_DIR: "/cfg" }),
    ).toBe("/cfg/.claude.json")
  })
})

describe("replacing winvm-<name> servers with winvm", () => {
  const legacy = (instance: string): Record<string, unknown> => ({
    command: APP,
    args: ["mcp", "-i", instance],
  })
  const foreign = { command: "npx", args: ["-y", "winvm-notes-server"] }
  const config = (): string => join(dir, "config.json")
  const servers = (): Record<string, unknown> =>
    (
      JSON.parse(readFileSync(config(), "utf8")) as {
        mcpServers: Record<string, unknown>
      }
    ).mcpServers
  const seed = (): void => {
    writeFileSync(
      config(),
      JSON.stringify({
        userID: "u",
        mcpServers: {
          "winvm-demo": legacy("demo"),
          "winvm-ui": legacy("ui"),
          "winvm-notes": foreign,
          filesystem: { command: "npx", args: ["fs"] },
        },
      }),
    )
  }

  it("knows winvm's own old registrations by their command", () => {
    expect(legacyInstance("winvm-demo", legacy("demo"))).toBe("demo")
    expect(
      legacyInstance("winvm-x", {
        type: "stdio",
        command: "/opt/bun",
        args: ["/repo/apps/cli/src/winvm.ts", "mcp", "-i", "x"],
      }),
    ).toBe("x")
    expect(legacyInstance("winvm-notes", foreign)).toBeNull()
    expect(
      legacyInstance("winvm-demo", {
        command: "/usr/bin/other",
        args: ["mcp", "-i", "demo"],
      }),
    ).toBeNull()
    expect(legacyInstance("winvm-demo", legacy("ui"))).toBeNull()
    expect(legacyInstance("winvm", { command: APP, args: ["mcp"] })).toBeNull()
    expect(legacyInstance("demo", legacy("demo"))).toBeNull()
    expect(legacyInstance("winvm-demo", { command: APP })).toBeNull()
  })

  it("rewrites Claude Desktop's config once: winvm in, winvm's old entries out, the rest kept", () => {
    seed()
    const r = desktopInstall(config(), L, new Date(2026, 11, 15, 1, 2, 3))
    expect(r).toEqual({
      changed: true,
      backup: `${config()}.winvm-backup-20261215-010203`,
      removed: ["winvm-demo", "winvm-ui"],
    })
    expect(Object.keys(servers()).sort()).toEqual([
      "filesystem",
      "winvm",
      "winvm-notes",
    ])
    expect(servers().winvm).toEqual({ command: APP, args: ["mcp"] })
    expect(servers()["winvm-notes"]).toEqual(foreign)
    const after = readFileSync(config(), "utf8")
    expect(desktopInstall(config(), L)).toEqual({
      changed: false,
      backup: null,
      removed: [],
    })
    expect(readFileSync(config(), "utf8")).toBe(after)
    expect(legacyIn(config())).toEqual([])
  })

  it("removes an old entry that comes back even when winvm is already current", () => {
    writeFileSync(
      config(),
      JSON.stringify({
        mcpServers: {
          winvm: { command: APP, args: ["mcp"] },
          "winvm-demo": legacy("demo"),
        },
      }),
    )
    expect(desktopInstall(config(), L).removed).toEqual(["winvm-demo"])
    expect(Object.keys(servers())).toEqual(["winvm"])
  })

  it("uninstalls winvm and its old entries from Claude Desktop, and nothing else", () => {
    seed()
    desktopInstall(config(), L)
    writeFileSync(
      config(),
      JSON.stringify({
        mcpServers: { ...servers(), "winvm-pi": legacy("pi") },
      }),
    )
    expect(desktopUninstall(config()).removed).toEqual(["winvm", "winvm-pi"])
    expect(Object.keys(servers()).sort()).toEqual(["filesystem", "winvm-notes"])
  })

  it("adds winvm to Claude Code before removing the old entries, and a rerun does nothing", () => {
    seed()
    const c = fakeClaude(config())
    expect(codeInstall(c.run, config(), L)).toEqual({
      changed: true,
      backup: null,
      removed: ["winvm-demo", "winvm-ui"],
    })
    expect(c.calls.map((a) => `${a[1] ?? ""} ${a[4] ?? ""}`)).toEqual([
      "add winvm",
      "remove winvm-demo",
      "remove winvm-ui",
    ])
    expect(Object.keys(servers()).sort()).toEqual([
      "filesystem",
      "winvm",
      "winvm-notes",
    ])
    expect(codeInstall(c.run, config(), L)).toEqual({
      changed: false,
      backup: null,
      removed: [],
    })
    expect(c.calls).toHaveLength(3)
  })

  it("leaves every old entry in place when adding winvm fails, and finishes on a retry after a failed removal", () => {
    seed()
    const c = fakeClaude(config())
    const refuse =
      (what: string) =>
      (argv: readonly string[]): Ran =>
        `${argv[1] ?? ""} ${argv[4] ?? ""}` === what
          ? { code: 1, stdout: "", stderr: "busy" }
          : c.run(argv)
    expect(() => codeInstall(refuse("add winvm"), config(), L)).toThrow(
      "claude mcp add failed: busy",
    )
    expect(legacyIn(config())).toEqual(["winvm-demo", "winvm-ui"])
    expect(servers().winvm).toBeUndefined()

    expect(() => codeInstall(refuse("remove winvm-ui"), config(), L)).toThrow(
      "claude mcp remove winvm-ui failed: busy",
    )
    expect(Object.keys(servers()).sort()).toEqual([
      "filesystem",
      "winvm",
      "winvm-notes",
      "winvm-ui",
    ])
    c.calls.length = 0
    expect(codeInstall(c.run, config(), L).removed).toEqual(["winvm-ui"])
    expect(c.calls.map((a) => a[1])).toEqual(["remove"])
    expect(Object.keys(servers()).sort()).toEqual([
      "filesystem",
      "winvm",
      "winvm-notes",
    ])
  })

  it("migrates only the clients that have old entries, and reports a failure without stopping the others", () => {
    const installed: string[] = []
    expect(
      migrateAll(
        (id) => (id === "claude-desktop" ? ["winvm-demo"] : []),
        (id) => {
          installed.push(id)
          return ["winvm-demo"]
        },
      ),
    ).toEqual([
      { client: "claude-desktop", removed: ["winvm-demo"], error: null },
    ])
    expect(installed).toEqual(["claude-desktop"])
    expect(
      migrateAll(
        () => ["winvm-demo"],
        (id) => {
          if (id === "claude-code") throw new Error("claude wasn't found")
          return ["winvm-demo"]
        },
      ),
    ).toEqual([
      { client: "claude-code", removed: [], error: "claude wasn't found" },
      { client: "claude-desktop", removed: ["winvm-demo"], error: null },
    ])
    expect(
      migrateAll(
        () => [],
        () => {
          throw new Error("not called")
        },
      ),
    ).toEqual([])
  })
})

describe("the migration the app runs at launch", () => {
  const plist = (version: string): string =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict>\n</plist>\n`
  const bundle = (version: string | null): string => {
    const app = join(dir, `v${version ?? "none"}`, "winvm.app")
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
    if (version !== null)
      writeFileSync(join(app, "Contents", "Info.plist"), plist(version))
    return join(app, "Contents", "MacOS", "winvm")
  }

  it("reads the version of the app bundle the CLI is in", () => {
    expect(bundleVersion(bundle("0.2.0"))).toBe("0.2.0")
    expect(bundleVersion(bundle("0.0.0"))).toBe("0.0.0")
    expect(bundleVersion(bundle(null))).toBeNull()
    expect(bundleVersion("/usr/local/bin/winvm")).toBeNull()
  })

  it("runs only from an installed release of the app", () => {
    const app = (command: string): Launch => ({ ...L, command, from: "app" })
    expect(migrationSkipped(app(bundle("0.2.0")), "0.2.0")).toBeNull()
    for (const version of ["0.0.0", "", null])
      expect(migrationSkipped(app(bundle("0.0.0")), version)).toContain(
        "is a development build",
      )
    const source: Launch = {
      command: "/opt/bun",
      args: ["/repo/apps/cli/src/winvm.ts", "mcp"],
      env: {},
      from: "source",
    }
    expect(migrationSkipped(source, null)).toContain(
      "only runs from an installed release of the winvm app",
    )
    expect(migrationSkipped({ ...source, from: "cli" }, null)).toContain(
      "winvm mcp install claude-code",
    )
  })

  it("leaves Claude's settings alone when run from a source checkout", () => {
    const desktop = join(dir, "claude_desktop_config.json")
    const before = JSON.stringify({
      mcpServers: {
        "winvm-demo": {
          command: "/opt/bun",
          args: ["/repo/apps/cli/src/winvm.ts", "mcp", "-i", "demo"],
        },
      },
    })
    writeFileSync(desktop, before)
    const ran = join(dir, "claude-ran")
    const claude = join(dir, "claude")
    writeFileSync(
      claude,
      `#!/bin/sh\necho "$@" >> "${ran}"\necho "winvm-demo: x mcp -i demo"\n`,
    )
    chmodSync(claude, 0o755)
    const cli = resolve(
      import.meta.dir,
      "..",
      "..",
      "..",
      "apps",
      "cli",
      "src",
      "winvm.ts",
    )
    const r = Bun.spawnSync([process.execPath, cli, "mcp", "migrate"], {
      env: {
        ...process.env,
        WINVM_HOME: join(dir, "home"),
        WINVM_CLAUDE_DESKTOP_CONFIG: desktop,
        CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
        WINVM_CLAUDE: claude,
      },
    })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.toString()).toContain(
      "Skipped: winvm mcp migrate only runs",
    )
    expect(readFileSync(desktop, "utf8")).toBe(before)
    expect(existsSync(ran)).toBe(false)
    expect(backups()).toEqual([])
  })
})
