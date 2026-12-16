import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { DirListing, ExecResponse } from "../src/agent"
import { AgentError } from "../src/agent"
import {
  admit,
  authorize,
  check,
  LEVELS,
  type Level,
  loadPolicy,
  type MacDecision,
  macAccess,
  type Op,
} from "../src/agentpolicy"
import type { Result } from "../src/cua"
import { callTool, cuaHandler } from "../src/cuacmds"
import type { AgentLike, Deps, ToolResult } from "../src/mcp"
import { Tools } from "../src/mcp"
import { settingsPath } from "../src/settings"

const HOME = "/Users/tester"
const PREFIX = resolve(tmpdir(), "winvm-agentaccess-")
let dir = ""
let env: Record<string, string> = {}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(PREFIX))
  env = { HOME, XDG_CONFIG_HOME: join(dir, "config") }
})

afterEach(() => {
  if (
    dir.startsWith(realpathSync(tmpdir())) &&
    dir.includes("winvm-agentaccess-")
  )
    rmSync(dir, { recursive: true, force: true })
})

function writeAgents(agents: unknown): void {
  mkdirSync(join(dir, "config", "winvm"), { recursive: true })
  writeFileSync(settingsPath(env), JSON.stringify({ agents }))
}

const ok = (t = "OK"): Result => ({
  content: [{ type: "text", text: t }],
  isError: false,
  ms: {},
})

type Tree = Readonly<Record<string, readonly { name: string; dir: boolean }[]>>

class FakeAgent implements AgentLike {
  readonly puts: string[] = []
  readonly mkdirs: string[] = []
  readonly downloads: string[] = []
  execs = 0
  private readonly tree: Tree
  constructor(tree: Tree = {}) {
    this.tree = tree
  }
  async exec(): Promise<ExecResponse> {
    this.execs += 1
    return await Promise.resolve({
      code: 0,
      stdout: "hi",
      stderr: "",
      ms: 1,
      timedOut: false,
    })
  }
  async pwsh(): Promise<{
    code: number
    output: string
    ms: number
    timedOut: boolean
  }> {
    return await Promise.resolve({
      code: 0,
      output: "Windows 11",
      ms: 1,
      timedOut: false,
    })
  }
  async list(path = ""): Promise<DirListing> {
    const entries = this.tree[path]
    if (entries === undefined)
      throw new AgentError(
        "agent GET /fs/list: 400 not a folder",
        400,
        "notdir",
      )
    return await Promise.resolve({
      path,
      entries: entries.map((e) => ({ ...e, size: 1, modified: 0 })),
      total: entries.length,
      places: [],
    } as unknown as DirListing)
  }
  async mkdir(path: string): Promise<{ path: string }> {
    this.mkdirs.push(path)
    return await Promise.resolve({ path })
  }
  async put(
    guest: string,
    data: unknown,
  ): Promise<{ bytes: number; ms: number }> {
    this.puts.push(guest)
    return { bytes: data instanceof Blob ? data.size : 0, ms: 1 }
  }
  async download(guest: string): Promise<ReadableStream<Uint8Array>> {
    this.downloads.push(guest)
    return await Promise.resolve(new Blob([`data of ${guest}`]).stream())
  }
}

function setup(
  o: { readonly agent?: FakeAgent; readonly mac?: Deps["macAccess"] } = {},
): { tools: Tools; acted: string[]; agent: FakeAgent } {
  const acted: string[] = []
  const agent = o.agent ?? new FakeAgent({ "": [] })
  const deps: Deps = {
    presence: (name) => ({
      exists: name !== "ghost",
      running: true,
      others: ["demo", "ui"],
    }),
    instances: () => [
      { name: "demo", running: true },
      { name: "ui", running: false },
    ],
    authorize: (iface, instance, tool, input) =>
      o.mac === undefined
        ? check(iface, instance, tool, input, env)
        : authorize(iface, instance, tool, env),
    macAccess:
      o.mac ?? ((instance, path, op) => macAccess(instance, path, op, env)),
    policy: () => loadPolicy(env),
    guest: (name) => ({
      name,
      screen: {
        run: async (action) => {
          acted.push(action)
          return await Promise.resolve(ok())
        },
        display: async () =>
          await Promise.resolve({
            native: { width: 1280, height: 800 },
            scale: 1,
            size: { width: 1280, height: 800 },
          }),
        close: () => undefined,
      },
      extras: {
        run: async (action) => {
          acted.push(action)
          return await Promise.resolve(ok())
        },
      },
      agent: async () => await Promise.resolve(agent),
      agentIfUp: async () => await Promise.resolve(null),
    }),
    active: async (_name, work) => await work,
  }
  return { tools: new Tools(deps), acted, agent }
}

const text = (r: ToolResult): string =>
  r.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n")

const SAMPLES: Readonly<
  Record<
    string,
    { readonly input: Record<string, unknown>; readonly needs: Level }
  >
> = {
  screenshot: { input: {}, needs: "observe" },
  find_text: { input: { text: "OK" }, needs: "observe" },
  list_files: { input: {}, needs: "observe" },
  status: { input: {}, needs: "observe" },
  click: { input: { x: 1, y: 2 }, needs: "interact" },
  key: { input: { keys: "ctrl+s" }, needs: "interact" },
  find_and_click: { input: { name: "OK" }, needs: "interact" },
  run: { input: { command: "whoami" }, needs: "full" },
}

const ONLY_USER =
  "Only the user can change this, in winvm → Settings → AI agents."
const NO_WORKAROUND = "Don't try to work around it"

describe("MCP tools under the agent policy", () => {
  it("are all refused on a VM nobody configured, saying access is off", async () => {
    const { tools, acted, agent } = setup()
    for (const [tool, { input }] of Object.entries(SAMPLES)) {
      const r = await tools.call(tool, { instance: "demo", ...input })
      expect(r.isError).toBe(true)
      expect(text(r)).toBe(
        `AI agent access is off for the VM "demo" (MCP), so the ${tool} tool was refused. ${ONLY_USER} ${NO_WORKAROUND} with another tool, the winvm CLI or the settings file; tell the user what you need instead.`,
      )
    }
    expect(acted).toEqual([])
    expect(agent.execs).toBe(0)
  })

  it("follow each level, from observe to full", async () => {
    for (const level of LEVELS) {
      writeAgents({ instances: { demo: { mcp: level } } })
      const { tools } = setup()
      for (const [tool, { input, needs }] of Object.entries(SAMPLES)) {
        const r = await tools.call(tool, { instance: "demo", ...input })
        const allowed = LEVELS.indexOf(level) >= LEVELS.indexOf(needs)
        expect([tool, level, r.isError === true]).toEqual([
          tool,
          level,
          !allowed,
        ])
        if (!allowed && level !== "off")
          expect(text(r)).toStartWith(
            `the ${tool} tool was refused on the VM "demo": it needs ${needs} access, and AI agents have ${level} access there (MCP). ${ONLY_USER}`,
          )
      }
    }
  })

  it("take the instance's own level over the winvm-wide one", async () => {
    writeAgents({
      winvm: { mcp: "interact" },
      instances: { ui: { mcp: "off" }, demo: { mcp: "full" } },
    })
    const { tools } = setup()
    expect(
      (await tools.call("run", { instance: "demo", command: "x" })).isError,
    ).toBeUndefined()
    const ui = await tools.call("click", { instance: "ui", x: 1, y: 1 })
    expect(text(ui)).toContain('AI agent access is off for the VM "ui"')
    writeAgents({ winvm: { mcp: "interact" } })
    expect(
      (await tools.call("click", { instance: "ui", x: 1, y: 1 })).isError,
    ).toBeUndefined()
    expect(
      text(await tools.call("run", { instance: "ui", command: "x" })),
    ).toContain("have interact access there")
  })

  it("say a VM that doesn't exist is missing, not off", async () => {
    const { tools } = setup()
    const r = await tools.call("screenshot", { instance: "ghost" })
    expect(text(r)).toContain('no winvm instance named "ghost"')
  })

  it("list every VM's level and Mac folders in status, which needs no access", async () => {
    writeAgents({
      winvm: { mcp: "observe" },
      instances: {
        demo: {
          mcp: "full",
          folders: [{ path: "~/Projects/shared", ops: ["read"] }],
        },
      },
    })
    const { tools } = setup()
    const r = await tools.call("status", {})
    expect(r.isError).toBeUndefined()
    expect(text(r)).toContain(
      [
        "  demo: running",
        "    AI agent access full: also run and the copy tools; Mac folders: ~/winvm-transfer/demo (read, write), ~/Projects/shared (read)",
        "  ui: stopped (start it with winvm start -i ui)",
        "    AI agent access observe: screenshot, find_text, list_files and status",
      ].join("\n"),
    )
    expect(text(r)).toContain(ONLY_USER)
    writeFileSync(settingsPath(env), "{ broken")
    const broken = text(await tools.call("status", {}))
    expect(broken).toContain("    AI agent access off: AI agents can't use it")
    expect(broken).toContain("AI agent access is off for every VM:")
  })
})

describe("the copy tools under the agent policy", () => {
  it("refuse Mac paths outside the VM's folders before reaching the guest", async () => {
    writeAgents({ winvm: { mcp: "full" } })
    const { tools, agent } = setup()
    const ssh = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: "~/.ssh/id_ed25519",
      windows_path: "C:\\x",
    })
    expect(text(ssh)).toContain("always off-limits to AI agents")
    const relative = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: "notes/x.txt",
      windows_path: "C:\\x",
    })
    expect(text(relative)).toContain("absolute path")
    const docs = await tools.call("copy_from_windows", {
      instance: "demo",
      windows_path: "C:\\x.txt",
      mac_path: "~/Documents/x.txt",
    })
    expect(text(docs)).toContain(
      'AI agents may not write to ~/Documents/x.txt for the VM "demo"; its transfer folder is ~/winvm-transfer/demo.',
    )
    expect(agent.puts).toEqual([])
    expect(agent.downloads).toEqual([])
  })

  const notSecret = (_instance: string, path: string, op: Op): MacDecision =>
    path.includes("secret")
      ? { allowed: false, reason: `${path} is off-limits.` }
      : {
          allowed: true,
          root: path,
          relative: "",
          op,
          from: "winvm",
          protectedByMacOS: false,
        }

  it("refuse a whole folder before the first byte when one entry is denied", async () => {
    writeAgents({ winvm: { mcp: "full" } })
    mkdirSync(join(dir, "up", "sub"), { recursive: true })
    writeFileSync(join(dir, "up", "a.txt"), "a")
    writeFileSync(join(dir, "up", "sub", "secret.txt"), "s")
    const agent = new FakeAgent({
      "C:\\w": [
        { name: "a.txt", dir: false },
        { name: "deep", dir: true },
      ],
      "C:\\w\\deep": [{ name: "secret.txt", dir: false }],
    })
    const { tools } = setup({ agent, mac: notSecret })
    const up = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: join(dir, "up"),
      windows_path: "C:\\up",
    })
    expect(up.isError).toBe(true)
    expect(text(up)).toBe(
      `Nothing was copied. ${join(dir, "up", "sub", "secret.txt")} is off-limits.`,
    )
    expect(agent.mkdirs).toEqual([])
    expect(agent.puts).toEqual([])
    const down = await tools.call("copy_from_windows", {
      instance: "demo",
      windows_path: "C:\\w",
      mac_path: join(dir, "down"),
    })
    expect(text(down)).toBe(
      `Nothing was copied. ${join(dir, "down", "deep", "secret.txt")} is off-limits.`,
    )
    expect(agent.downloads).toEqual([])
    expect(existsSync(join(dir, "down"))).toBe(false)
  })

  it("refuse symbolic and hard links in a Mac folder before sending anything", async () => {
    writeAgents({ winvm: { mcp: "full" } })
    const { tools, agent } = setup({ mac: notSecret })
    mkdirSync(join(dir, "up"))
    writeFileSync(join(dir, "up", "a.txt"), "a")
    writeFileSync(join(dir, "elsewhere.txt"), "e")
    symlinkSync(join(dir, "elsewhere.txt"), join(dir, "up", "z-link"))
    const linked = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: join(dir, "up"),
      windows_path: "C:\\up",
    })
    expect(text(linked)).toContain("is a symbolic link")
    rmSync(join(dir, "up", "z-link"))
    linkSync(join(dir, "elsewhere.txt"), join(dir, "up", "z-hard"))
    const hard = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: join(dir, "up"),
      windows_path: "C:\\up",
    })
    expect(text(hard)).toContain("has other hard links")
    symlinkSync(join(dir, "up"), join(dir, "via"))
    const via = await tools.call("copy_to_windows", {
      instance: "demo",
      mac_path: join(dir, "via", "a.txt"),
      windows_path: "C:\\a.txt",
    })
    expect(text(via)).toContain("reached through a symbolic link")
    expect(agent.puts).toEqual([])
  })

  it("make the VM's transfer folder the first time a copy needs it", async () => {
    writeAgents({ winvm: { mcp: "full" } })
    const transfer = (instance: string): string =>
      join(dir, "winvm-transfer", instance)
    const inTransfer = (
      instance: string,
      path: string,
      op: Op,
    ): MacDecision => {
      const root = transfer(instance)
      return path === root || path.startsWith(`${root}/`)
        ? {
            allowed: true,
            root,
            relative: path.slice(root.length + 1),
            op,
            from: "built-in",
            protectedByMacOS: false,
          }
        : { allowed: false, reason: "outside the transfer folder" }
    }
    const agent = new FakeAgent({
      "C:\\w": [
        { name: "a.txt", dir: false },
        { name: "sub", dir: true },
      ],
      "C:\\w\\sub": [{ name: "b.txt", dir: false }],
    })
    const { tools } = setup({ agent, mac: inTransfer })
    const one = await tools.call("copy_from_windows", {
      instance: "demo",
      windows_path: "C:\\notes.txt",
      mac_path: join(transfer("demo"), "notes.txt"),
    })
    expect(text(one)).toContain("bytes")
    expect(readFileSync(join(transfer("demo"), "notes.txt"), "utf8")).toBe(
      "data of C:\\notes.txt",
    )
    const tree = await tools.call("copy_from_windows", {
      instance: "demo",
      windows_path: "C:\\w",
      mac_path: join(transfer("demo"), "w"),
    })
    expect(text(tree)).toContain("2 files")
    expect(
      readFileSync(join(transfer("demo"), "w", "sub", "b.txt"), "utf8"),
    ).toBe("data of C:\\w\\sub\\b.txt")
    expect(existsSync(transfer("ui"))).toBe(false)
    const missing = await tools.call("copy_to_windows", {
      instance: "ui",
      mac_path: join(transfer("ui"), "report.docx"),
      windows_path: "C:\\report.docx",
    })
    expect(text(missing)).toContain("doesn't exist on the Mac")
    expect(existsSync(transfer("ui"))).toBe(true)
  })
})

describe("cua under the agent policy", () => {
  const served = (): {
    handle: (req: Request) => Promise<Response>
    ran: string[]
  } => {
    const ran: string[] = []
    const run = async (action: string): Promise<Result> => {
      ran.push(action)
      return await Promise.resolve(ok())
    }
    return {
      ran,
      handle: cuaHandler({
        instance: "demo",
        computer: {
          run: async (a) => await run(typeof a === "string" ? a : ""),
          display: async () =>
            await Promise.resolve({
              native: { width: 1280, height: 800 },
              scale: 1,
              size: { width: 1280, height: 800 },
            }),
        },
        extras: { run },
        token: "t",
        env,
      }),
    }
  }
  const request = (path: string, body?: unknown): Request =>
    new Request(`http://127.0.0.1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer t" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  it("refuses every request while cua is off, even when MCP is on", async () => {
    writeAgents({ winvm: { mcp: "full" } })
    const { handle, ran } = served()
    const info = await handle(request("/v1/info"))
    expect(info.status).toBe(403)
    expect(((await info.json()) as { error: string }).error).toContain(
      'AI agent access is off for the VM "demo" (cua), so the info action was refused.',
    )
    expect((await handle(request("/v1/extra"))).status).toBe(403)
    const shot = await handle(request("/v1/computer", { action: "screenshot" }))
    expect(shot.status).toBe(403)
    expect(((await shot.json()) as { is_error: boolean }).is_error).toBe(true)
    expect(ran).toEqual([])
  })

  it("serves each action only at its level", async () => {
    writeAgents({ instances: { demo: { cua: "observe" } } })
    const { handle, ran } = served()
    expect((await handle(request("/v1/info"))).status).toBe(200)
    expect(
      (await handle(request("/v1/computer", { action: "screenshot" }))).status,
    ).toBe(200)
    expect(
      (await handle(request("/v1/extra", { action: "ocr_find", text: "x" })))
        .status,
    ).toBe(200)
    const click = await handle(
      request("/v1/computer", { action: "left_click", coordinate: [1, 1] }),
    )
    expect(click.status).toBe(403)
    expect(((await click.json()) as { error: string }).error).toContain(
      'the left_click action was refused on the VM "demo": it needs interact access, and AI agents have observe access there (cua).',
    )
    expect(
      (await handle(request("/v1/extra", { action: "ui_click", name: "OK" })))
        .status,
    ).toBe(403)
    writeAgents({ instances: { demo: { cua: "interact" } } })
    expect(
      (
        await handle(
          request("/v1/computer", { action: "left_click", coordinate: [1, 1] }),
        )
      ).status,
    ).toBe(200)
    expect(ran).toEqual(["screenshot", "ocr_find", "left_click"])
  })

  it("checks every tool call cua run makes", async () => {
    const ran: string[] = []
    const run = async (action: string): Promise<Result> => {
      ran.push(action)
      return await Promise.resolve(ok())
    }
    const o = {
      instance: "demo",
      computer: { run: async (a: unknown) => await run(String(a)) },
      extras: { run },
      useExtras: true,
      env,
    }
    const call = async (name: string, computer = true): Promise<Result> =>
      await callTool(o, { name, computer }, {})
    expect((await call("screenshot")).isError).toBe(true)
    writeAgents({ winvm: { cua: "observe" } })
    expect((await call("screenshot")).isError).toBe(false)
    expect((await call("ocr_find", false)).isError).toBe(false)
    expect((await call("left_click")).isError).toBe(true)
    expect((await call("ui_click", false)).isError).toBe(true)
    writeAgents({ winvm: { cua: "full" } })
    expect((await call("ui_click", false)).isError).toBe(false)
    expect(
      (
        await callTool(
          { ...o, useExtras: false },
          { name: "ui_click", computer: false },
          {},
        )
      ).isError,
    ).toBe(true)
    expect(ran).toEqual(["screenshot", "ocr_find", "ui_click"])
  })

  it("won't start serve or run on a VM where cua is off", () => {
    const d = admit("cua", "demo", "winvm cua serve", env)
    expect(d.allowed ? "" : d.reason).toContain(
      'AI agent access is off for the VM "demo" (cua), so winvm cua serve was refused.',
    )
    writeAgents({ instances: { demo: { cua: "observe" } } })
    expect(admit("cua", "demo", "winvm cua serve", env).allowed).toBe(true)
  })
})
