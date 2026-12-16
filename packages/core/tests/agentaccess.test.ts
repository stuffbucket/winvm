import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { DirListing, ExecResponse } from "../src/agent"
import { AgentError } from "../src/agent"
import {
  admit,
  check,
  LEVELS,
  type Level,
  loadPolicy,
  macAccess,
} from "../src/agentpolicy"
import type { Result } from "../src/cua"
import { callTool, cuaHandler } from "../src/cuacmds"
import { KEEPER_PROTOCOL } from "../src/keeper"
import { keeperDir, keeperSocket } from "../src/kept"
import { brokerFiles, keeperFiles, type MacFiles } from "../src/macfiles"
import type { AgentLike, Deps, ToolResult } from "../src/mcp"
import { Tools } from "../src/mcp"
import type { Notice, Sent } from "../src/notices"
import type { Paths } from "../src/paths"
import { settingsPath } from "../src/settings"
import { ALLOW_ALL } from "./fakes/access"
import { type Broker, brokerUsable, startBroker } from "./fakes/broker"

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
  readonly streams: string[] = []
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
    data: ReadableStream<Uint8Array>,
  ): Promise<{ bytes: number; ms: number }> {
    const body = await new Response(data).text()
    this.puts.push(`${guest}=${body}`)
    return { bytes: body.length, ms: 1 }
  }
  async stream(
    guest: string,
  ): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
    this.streams.push(guest)
    const data = new Blob([`data of ${guest}`])
    return await Promise.resolve({ size: data.size, body: data.stream() })
  }
}

function setup(
  o: {
    readonly agent?: FakeAgent
    readonly files?: Deps["macFiles"]
    readonly notify?: Deps["notify"]
  } = {},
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
      check(iface, instance, tool, input, env),
    macAccess: (instance, path, op) => macAccess(instance, path, op, env),
    macFiles: o.files ?? ALLOW_ALL.macFiles,
    notify: o.notify ?? ALLOW_ALL.notify,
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
    expect(agent.streams).toEqual([])
  })
  describe("a folder macOS protects", () => {
    const order: string[] = []
    const notices: Notice[] = []
    const files: Deps["macFiles"] = async () => {
      order.push("broker")
      return await Promise.reject(new Error("no broker in this test"))
    }
    const notify =
      (sent: Sent): Deps["notify"] =>
      async (n) => {
        order.push("notice")
        notices.push(n)
        return await Promise.resolve(sent)
      }
    beforeEach(() => {
      order.length = 0
      notices.length = 0
      writeAgents({
        winvm: {
          mcp: "full",
          folders: [
            { path: "~/Downloads", ops: ["read", "write"] },
            { path: "~/work", ops: ["read"] },
          ],
        },
      })
    })

    it("is announced to the user before the keeper is asked for it", async () => {
      const { tools } = setup({
        files,
        notify: notify({ outcome: "shown", reason: null }),
      })
      const r = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/Downloads/report.pdf",
        windows_path: "C:\\x",
      })
      expect(text(r)).toBe("no broker in this test")
      expect(order).toEqual(["notice", "broker"])
      expect(notices).toEqual([
        {
          kind: "agentAccess",
          title: "AI agent on “demo”: Downloads folder",
          body: "Its copy_to_windows tool wants to read ~/Downloads/report.pdf. If macOS now asks whether “winvm” can access your Downloads folder, it’s for this.",
          target: "settings/agents",
        },
      ])
    })

    it("is refused, without reaching the keeper, when the notice can't be shown", async () => {
      const agent = new FakeAgent({ "C:\\w": [{ name: "a.txt", dir: false }] })
      const { tools } = setup({
        agent,
        files,
        notify: notify({
          outcome: "unavailable",
          reason: "not running from an app bundle",
        }),
      })
      const up = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/Downloads/report.pdf",
        windows_path: "C:\\x",
      })
      expect(up.isError).toBe(true)
      expect(text(up)).toBe(
        "Nothing was copied. macOS protects the user's Downloads folder, so before an AI agent opens ~/Downloads/report.pdf winvm shows a notification saying which VM and tool are asking, and it couldn't be shown (not running from an app bundle). This copy of winvm can't show notifications; they need the installed, signed winvm app. Don't try to work around it.",
      )
      const down = await tools.call("copy_from_windows", {
        instance: "demo",
        windows_path: "C:\\w",
        mac_path: "~/Downloads/w",
      })
      expect(down.isError).toBe(true)
      expect(text(down)).toContain("couldn't be shown")
      expect(order).toEqual(["notice", "notice"])
      expect(agent.streams).toEqual([])
    })

    it("explains each reason a notice wasn't seen and how to fix it", async () => {
      const cases: readonly [Sent["outcome"], string][] = [
        ["off", "turned off in winvm → Settings → Notifications"],
        ["no-app", "The winvm app isn't running"],
        ["no-answer", "didn't answer"],
        ["denied", "System Settings → Notifications → winvm"],
        ["quiet", "Banners or Alerts"],
        ["asking", "winvm is asking the user now"],
        ["not-asked", "Allow Notifications"],
        ["failed", "macOS didn't show it"],
      ]
      for (const [outcome, fix] of cases) {
        const { tools } = setup({
          files,
          notify: notify({ outcome, reason: null }),
        })
        const r = await tools.call("copy_to_windows", {
          instance: "demo",
          mac_path: "~/Downloads",
          windows_path: "C:\\x",
        })
        expect([outcome, r.isError, text(r).includes(fix)]).toEqual([
          outcome,
          true,
          true,
        ])
      }
      expect(order.every((o) => o === "notice")).toBe(true)
    })

    it("is announced for a folder that holds one", async () => {
      writeAgents({
        winvm: { mcp: "full", folders: [{ path: "~", ops: ["read"] }] },
      })
      const { tools } = setup({
        files,
        notify: notify({ outcome: "shown", reason: null }),
      })
      await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~",
        windows_path: "C:\\x",
      })
      expect(order).toEqual(["notice", "broker"])
      expect(notices[0]?.title).toBe(
        "AI agent on “demo”: Desktop folder, Documents folder, Downloads folder and iCloud Drive",
      )
    })

    it("isn't announced for other folders", async () => {
      const { tools } = setup({
        files,
        notify: notify({ outcome: "unavailable", reason: null }),
      })
      const r = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/work/a.txt",
        windows_path: "C:\\x",
      })
      expect(text(r)).toBe("no broker in this test")
      expect(order).toEqual(["broker"])
    })
  })

  it("say a VM's keeper must restart when it predates the file broker", async () => {
    const base = realpathSync(mkdtempSync("/tmp/wva-"))
    const p = { dir: base } as Paths
    try {
      await expect(keeperFiles("demo", p)).rejects.toThrow(
        'the keeper for "demo" isn\'t answering',
      )
      mkdirSync(keeperDir(p))
      const server = createServer((socket) => {
        socket.on("data", () => {
          socket.end(
            `${JSON.stringify({ ok: true, pid: 9, protocol: KEEPER_PROTOCOL - 1 })}\n`,
          )
        })
      })
      await new Promise<void>((ready) => {
        server.listen(keeperSocket(p), ready)
      })
      try {
        await expect(keeperFiles("demo", p)).rejects.toThrow(
          `speaks protocol ${String(KEEPER_PROTOCOL - 1)}, older than this winvm's ${String(KEEPER_PROTOCOL)}, so it can't copy Mac files; stop and start the VM "demo" to update its keeper`,
        )
      } finally {
        server.close()
      }
    } finally {
      if (base.startsWith("/private/tmp/wva-"))
        rmSync(base, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!brokerUsable)(
  "the copy tools through the keeper's file broker (needs native/keeper built: cargo build)",
  () => {
    let base = ""
    let home = ""
    let brokers: Map<string, Promise<Broker>> = new Map()

    beforeEach(() => {
      base = realpathSync(mkdtempSync("/tmp/wva-"))
      home = join(base, "home")
      mkdirSync(home)
      env = { HOME: home, XDG_CONFIG_HOME: join(dir, "config") }
      brokers = new Map()
    })

    afterEach(async () => {
      for (const b of brokers.values()) (await b).stop()
      if (base.startsWith("/private/tmp/wva-"))
        rmSync(base, { recursive: true, force: true })
    })

    const files = async (instance: string): Promise<MacFiles> => {
      const have =
        brokers.get(instance) ??
        startBroker({
          home,
          instance,
          env: { XDG_CONFIG_HOME: join(dir, "config") },
        })
      brokers.set(instance, have)
      return brokerFiles((await have).socket)
    }

    it("refuse a whole folder before the first byte when one entry is denied", async () => {
      writeAgents({
        winvm: {
          mcp: "full",
          folders: [
            { path: "~/up", ops: ["read"] },
            { path: "~/up/sub", ops: [] },
            { path: "~/down", ops: ["write"] },
            { path: "~/down/deep", ops: [] },
          ],
        },
      })
      mkdirSync(join(home, "up", "sub"), { recursive: true })
      writeFileSync(join(home, "up", "a.txt"), "a")
      writeFileSync(join(home, "up", "sub", "secret.txt"), "s")
      const agent = new FakeAgent({
        "C:\\w": [
          { name: "a.txt", dir: false },
          { name: "deep", dir: true },
        ],
        "C:\\w\\deep": [{ name: "secret.txt", dir: false }],
      })
      const { tools } = setup({ agent, files })
      const up = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/up",
        windows_path: "C:\\up",
      })
      expect(up.isError).toBe(true)
      expect(text(up)).toStartWith("Nothing was copied. ")
      expect(text(up)).toContain("agents may not read ~/up/sub")
      expect(agent.mkdirs).toEqual([])
      expect(agent.puts).toEqual([])
      const down = await tools.call("copy_from_windows", {
        instance: "demo",
        windows_path: "C:\\w",
        mac_path: "~/down",
      })
      expect(text(down)).toStartWith(
        'Nothing was copied. AI agents may not write to ~/down/deep for the VM "demo".',
      )
      expect(agent.streams).toEqual([])
      expect(existsSync(join(home, "down"))).toBe(false)
    })

    it("refuse symbolic and hard links in a Mac folder before sending anything", async () => {
      writeAgents({
        winvm: { mcp: "full", folders: [{ path: "~/up", ops: ["read"] }] },
      })
      const { tools, agent } = setup({ files })
      mkdirSync(join(home, "up", "real"), { recursive: true })
      writeFileSync(join(home, "up", "real", "a.txt"), "a")
      writeFileSync(join(home, "elsewhere.txt"), "e")
      symlinkSync(join(home, "elsewhere.txt"), join(home, "up", "z-link"))
      const linked = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/up",
        windows_path: "C:\\up",
      })
      expect(text(linked)).toContain("is a symbolic link")
      rmSync(join(home, "up", "z-link"))
      linkSync(join(home, "elsewhere.txt"), join(home, "up", "z-hard"))
      const hard = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/up",
        windows_path: "C:\\up",
      })
      expect(text(hard)).toContain("has other hard links")
      rmSync(join(home, "up", "z-hard"))
      symlinkSync(join(home, "up", "real"), join(home, "up", "via"))
      const via = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/up/via/a.txt",
        windows_path: "C:\\a.txt",
      })
      expect(text(via)).toContain("symbolic links are not followed")
      expect(agent.puts).toEqual([])
    })

    it("copy both ways through the VM's transfer folder, made the first time a copy needs it", async () => {
      writeAgents({ winvm: { mcp: "full" } })
      const transfer = (instance: string): string =>
        join(home, "winvm-transfer", instance)
      const agent = new FakeAgent({
        "C:\\w": [
          { name: "a.txt", dir: false },
          { name: "sub", dir: true },
        ],
        "C:\\w\\sub": [{ name: "b.txt", dir: false }],
      })
      const { tools } = setup({ agent, files })
      const one = await tools.call("copy_from_windows", {
        instance: "demo",
        windows_path: "C:\\notes.txt",
        mac_path: "~/winvm-transfer/demo/notes.txt",
      })
      expect(text(one)).toContain("20 bytes")
      expect(readFileSync(join(transfer("demo"), "notes.txt"), "utf8")).toBe(
        "data of C:\\notes.txt",
      )
      const tree = await tools.call("copy_from_windows", {
        instance: "demo",
        windows_path: "C:\\w",
        mac_path: "~/winvm-transfer/demo/w",
      })
      expect(text(tree)).toContain("2 files")
      expect(
        readFileSync(join(transfer("demo"), "w", "sub", "b.txt"), "utf8"),
      ).toBe("data of C:\\w\\sub\\b.txt")
      const progress: number[] = []
      const up = await tools.call(
        "copy_to_windows",
        {
          instance: "demo",
          mac_path: "~/winvm-transfer/demo/w",
          windows_path: "C:\\up",
        },
        {
          signal: new AbortController().signal,
          report: (p) => {
            progress.push(p.progress)
            return Promise.resolve()
          },
        },
      )
      expect(text(up)).toContain("2 files, 40 bytes")
      expect(progress).toEqual([1, 2])
      expect(agent.puts.sort()).toEqual([
        "C:\\up\\a.txt=data of C:\\w\\a.txt",
        "C:\\up\\sub\\b.txt=data of C:\\w\\sub\\b.txt",
      ])
      expect(existsSync(transfer("ui"))).toBe(false)
      const missing = await tools.call("copy_to_windows", {
        instance: "ui",
        mac_path: "~/winvm-transfer/ui/report.docx",
        windows_path: "C:\\report.docx",
      })
      expect(text(missing)).toContain("doesn't exist on the Mac")
      expect(existsSync(transfer("ui"))).toBe(true)
      expect(readdirSync(transfer("demo")).sort()).toEqual(["notes.txt", "w"])
    })

    it("say the keeper stopped mid-copy, and what that left behind, instead of a socket error", async () => {
      writeAgents({ winvm: { mcp: "full" } })
      const transfer = join(home, "winvm-transfer", "demo")
      const size = 64 * 1024 * 1024
      const keeper = async (): Promise<void> => {
        ;(await brokers.get("demo"))?.stop()
      }
      const agent = new (class extends FakeAgent {
        override async put(
          guest: string,
          data: ReadableStream<Uint8Array>,
        ): Promise<{ bytes: number; ms: number }> {
          await keeper()
          await Bun.sleep(100)
          return await super.put(guest, data)
        }
        override async stream(): Promise<{
          size: number
          body: ReadableStream<Uint8Array>
        }> {
          let sent = 0
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (sent === 4 << 20) await keeper()
              await Bun.sleep(10)
              sent += 1 << 20
              controller.enqueue(new Uint8Array(1 << 20))
            },
          })
          return await Promise.resolve({ size, body })
        }
      })()
      const { tools } = setup({ agent, files })

      const down = await tools.call("copy_from_windows", {
        instance: "demo",
        windows_path: "C:\\big.bin",
        mac_path: "~/winvm-transfer/demo/big.bin",
      })
      expect(down.isError).toBe(true)
      expect(text(down)).toBe(
        `The VM's keeper stopped while saving ${transfer}/big.bin on the Mac. Nothing was left half-written: a file only takes its name once it arrives whole, and the keeper deletes the unfinished temporary file when it next starts. Files copied before it are in place. Try the copy again; if the VM stopped too, start it first.`,
      )
      expect(readdirSync(transfer).filter((n) => !n.endsWith(".part"))).toEqual(
        [],
      )

      rmSync((await brokers.get("demo"))?.socket ?? "", { force: true })
      brokers.delete("demo")
      writeFileSync(join(transfer, "big.bin"), new Uint8Array(size))
      const up = await tools.call("copy_to_windows", {
        instance: "demo",
        mac_path: "~/winvm-transfer/demo/big.bin",
        windows_path: "C:\\big.bin",
      })
      expect(up.isError).toBe(true)
      expect(text(up)).toBe(
        `The VM's keeper stopped while sending ${transfer}/big.bin from the Mac. Windows has no partial copy of it, since a file only takes its name there once it arrives whole; files copied before it are in place. Try the copy again; if the VM stopped too, start it first.`,
      )
      expect(agent.puts).toEqual([])
    }, 30_000)
  },
)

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
