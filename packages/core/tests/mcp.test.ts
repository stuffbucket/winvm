import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { Client } from "@modelcontextprotocol/client"
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/client/stdio"
import { InMemoryTransport } from "@modelcontextprotocol/server"

import type { DirListing, ExecResponse } from "../src/agent"
import { AgentError } from "../src/agent"
import type { Result } from "../src/cua"
import { Computer } from "../src/cua"
import type {
  AgentLike,
  Content,
  Deps,
  Guest,
  Scope,
  ScreenLike,
  ToolResult,
} from "../src/mcp"
import {
  authorizeAgentCall,
  clip,
  createServer,
  normalizeKeys,
  PS_BOOTSTRAP,
  shellArgv,
  TOOLS,
  Tools,
} from "../src/mcp"
import type { Paths } from "../src/paths"
import { ALLOW_ALL } from "./fakes/access"
import { FakeQmp } from "./fakes/qmp"

const ok = (text = "OK"): Result => ({
  content: [{ type: "text", text }],
  isError: false,
  ms: {},
})
const PNG_B64 = Buffer.from("not really a png").toString("base64")
const DEMO: Scope = { instance: "demo", only: false }

class FakeScreen implements ScreenLike {
  readonly calls: {
    action: string
    params: Readonly<Record<string, unknown>>
  }[] = []
  native = { width: 1920, height: 1080 }
  async run(
    action: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Result> {
    this.calls.push({ action, params })
    if (action === "screenshot")
      return {
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG_B64 },
          },
        ],
        isError: false,
        ms: {},
      }
    if (action === "key" && params.text === "nosuchkey")
      return {
        content: [{ type: "text", text: 'unknown key "nosuchkey"' }],
        isError: true,
        ms: {},
      }
    return await Promise.resolve(ok())
  }
  async display(): Promise<{
    native: { width: number; height: number }
    scale: number
    size: { width: number; height: number }
  }> {
    const scale = Math.min(
      1,
      1280 / this.native.width,
      800 / this.native.height,
    )
    return await Promise.resolve({
      native: this.native,
      scale,
      size: {
        width: Math.round(this.native.width * scale),
        height: Math.round(this.native.height * scale),
      },
    })
  }
  close(): void {}
}

class FakeGuestAgent implements AgentLike {
  readonly execs: {
    argv: readonly string[]
    o: Readonly<Record<string, unknown>>
  }[] = []
  readonly puts: [string, string][] = []
  readonly gets: [string, string][] = []
  reply: ExecResponse = {
    code: 0,
    stdout: "hello\r\n",
    stderr: "",
    ms: 5,
    timedOut: false,
  }
  wait: Promise<void> = Promise.resolve()
  spawnFails: (argv: readonly string[], cwd: unknown) => boolean = () => false
  async exec(
    argv: readonly string[],
    o: Readonly<Record<string, unknown>> = {},
  ): Promise<ExecResponse> {
    this.execs.push({ argv, o })
    await this.wait
    if (this.spawnFails(argv, o.cwd))
      throw new AgentError(
        `agent POST /exec: 500 ENOENT: no such file or directory, uv_spawn '${argv[0] ?? ""}'`,
        500,
      )
    return this.reply
  }
  async pwsh(): Promise<{
    code: number
    output: string
    ms: number
    timedOut: boolean
  }> {
    return await Promise.resolve({
      code: 0,
      output: "Windows 11 Pro 24H2 (10.0.26100.4349)\r\n",
      ms: 3,
      timedOut: false,
    })
  }
  async list(path = ""): Promise<DirListing> {
    if (path.endsWith(".txt"))
      throw new AgentError(
        "agent GET /fs/list: 400 not a folder",
        400,
        "notdir",
      )
    if (path.startsWith("C:\\nope"))
      throw new AgentError(
        `agent GET /fs/list: 404 no such folder: ${path}`,
        404,
        "notfound",
      )
    return await Promise.resolve({
      path: path === "" ? "C:\\Users\\Administrator\\Desktop" : path,
      entries: [
        {
          name: "work",
          dir: true,
          size: null,
          modified: Date.UTC(2026, 9, 1, 12, 0),
        },
        {
          name: "notes.txt",
          dir: false,
          size: 1234,
          modified: Date.UTC(2026, 9, 2, 12, 0),
        },
      ],
      total: 2,
      places: [{ kind: "desktop", path: "C:\\Users\\Administrator\\Desktop" }],
    } as unknown as DirListing)
  }
  async mkdir(path: string): Promise<{ path: string }> {
    return await Promise.resolve({ path })
  }
  async put(
    guest: string,
    data: unknown,
  ): Promise<{ bytes: number; ms: number }> {
    const text = data instanceof Blob ? await data.text() : String(data)
    this.puts.push([text, guest])
    return { bytes: text.length, ms: 1 }
  }
  async download(guest: string): Promise<ReadableStream<Uint8Array>> {
    this.gets.push([guest, ""])
    return await Promise.resolve(new Blob(["from windows"]).stream())
  }
}

function fakeDeps(
  o: {
    running?: Set<string>
    screen?: FakeScreen
    agent?: FakeGuestAgent
    extras?: (a: string, i: Readonly<Record<string, unknown>>) => Result
    screens?: Readonly<Record<string, FakeScreen>>
    authorize?: Deps["authorize"]
    macAccess?: Deps["macAccess"]
    policy?: Deps["policy"]
  } = {},
): {
  deps: Deps
  screen: FakeScreen
  agent: FakeGuestAgent
  active: string[]
  extrasCalls: [string, Readonly<Record<string, unknown>>][]
  authorized: [string, string, string][]
} {
  const running = o.running ?? new Set(["demo"])
  const screen = o.screen ?? new FakeScreen()
  const ag = o.agent ?? new FakeGuestAgent()
  const active: string[] = []
  const extrasCalls: [string, Readonly<Record<string, unknown>>][] = []
  const authorized: [string, string, string][] = []
  const guest = (name: string): Guest => ({
    name,
    screen: o.screens?.[name] ?? screen,
    extras: {
      run: async (a, i) => {
        extrasCalls.push([a, i])
        return await Promise.resolve(o.extras?.(a, i) ?? ok(`did ${a}`))
      },
    },
    agent: async () => await Promise.resolve(ag),
    agentIfUp: async () => await Promise.resolve(ag),
  })
  return {
    deps: {
      presence: (name) => ({
        exists: name !== "ghost",
        running: running.has(name),
        others: ["demo", "ui"],
      }),
      instances: () =>
        ["demo", "ui"].map((name) => ({ name, running: running.has(name) })),
      authorize: (iface, instance, tool, input) => {
        authorized.push([iface, instance, tool])
        return (o.authorize ?? ALLOW_ALL.authorize)(
          iface,
          instance,
          tool,
          input,
        )
      },
      macAccess: o.macAccess ?? ALLOW_ALL.macAccess,
      policy: o.policy ?? ALLOW_ALL.policy,
      guest,
      active: async (name, work) => {
        active.push(name)
        return await work
      },
    },
    screen,
    agent: ag,
    active,
    extrasCalls,
    authorized,
  }
}

const text = (r: ToolResult): string =>
  r.content
    .map((c: Content) => (c.type === "text" ? c.text : `[image ${c.mimeType}]`))
    .join("\n")

describe("the official MCP server", () => {
  const connected = async (
    tools = new Tools(fakeDeps().deps, DEMO),
  ): Promise<{
    client: Client
    server: ReturnType<typeof createServer>
  }> => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const server = createServer(tools, {
      name: "winvm-demo",
      version: "1.2.3",
    })
    await server.connect(serverTransport)
    const client = new Client({ name: "test", version: "1" })
    await client.connect(clientTransport)
    return { client, server }
  }

  it("negotiates through the SDK and exposes winvm's identity and instructions", async () => {
    const { client, server } = await connected()
    expect(client.getServerVersion()).toMatchObject({
      name: "winvm-demo",
      title: "winvm",
      version: "1.2.3",
    })
    expect(client.getServerCapabilities()?.tools).toBeDefined()
    expect(client.getInstructions()).toContain("Take a screenshot first")
    await client.close()
    await server.close()
  })

  it("lists every tool and calls one through the official client", async () => {
    const { client, server } = await connected()
    const listed = await client.listTools()
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "screenshot",
      "click",
      "double_click",
      "right_click",
      "move",
      "drag",
      "scroll",
      "type",
      "key",
      "find_and_click",
      "find_text",
      "run",
      "list_files",
      "copy_to_windows",
      "copy_from_windows",
      "status",
    ])
    for (const tool of listed.tools) {
      expect(tool.inputSchema.type).toBe("object")
      expect(tool.inputSchema.properties?.instance).toBeDefined()
    }
    const result = await client.callTool({ name: "status", arguments: {} })
    const block = result.content[0]
    if (block?.type !== "text") throw new Error("status returned no text")
    expect(block.text).toContain("Instance demo is running")
    expect(TOOLS.every((tool) => tool.description.length > 20)).toBe(true)
    await client.close()
    await server.close()
  })

  it("streams command progress through the official client", async () => {
    const agent = new FakeGuestAgent()
    let finish = (): void => undefined
    agent.wait = new Promise<void>((resolve) => {
      finish = resolve
    })
    const f = fakeDeps({ agent })
    const { client, server } = await connected(new Tools(f.deps, DEMO))
    const progress: number[] = []
    const call = client.callTool(
      { name: "run", arguments: { command: "Get-Date" } },
      {
        onprogress: (update) => {
          progress.push(update.progress)
        },
      },
    )
    for (let turn = 0; turn < 20 && progress.length === 0; turn += 1)
      await Promise.resolve()
    expect(progress).toEqual([0])
    finish()
    expect((await call).isError).not.toBe(true)
    await client.close()
    await server.close()
  })
})

describe("the tools", () => {
  it("say how to start a stopped instance, and name the ones there are for a missing one", async () => {
    const f = fakeDeps()
    const tools = new Tools(f.deps, DEMO)
    const stopped = await tools.call("click", { x: 1, y: 2, instance: "ui" })
    expect(stopped.isError).toBe(true)
    expect(text(stopped)).toBe(
      "Instance ui isn't running; start it with winvm start -i ui",
    )
    const missing = await tools.call("screenshot", { instance: "ghost" })
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('no winvm instance named "ghost"')
    expect(text(missing)).toContain("demo, ui")
    expect(f.screen.calls).toEqual([])
    const st = await tools.call("status", { instance: "ui" })
    expect(st.isError).toBeUndefined()
    expect(text(st)).toContain("winvm start -i ui")
  })

  it("returns a screenshot as an image, with its size and scale", async () => {
    const f = fakeDeps()
    const r = await new Tools(f.deps, DEMO).call("screenshot", {})
    expect(r.content[0]).toEqual({
      type: "image",
      data: PNG_B64,
      mimeType: "image/png",
    })
    expect(text(r)).toContain(
      "Screenshot 1280x720 of demo: the screen is 1920x1080, shown at 67%",
    )
    expect(f.active).toEqual(["demo"])
  })

  it("maps clicks, moves, drags, scrolls, typing and keys onto the executor's actions", async () => {
    const f = fakeDeps()
    const tools = new Tools(f.deps, DEMO)
    expect(text(await tools.call("click", { x: 10, y: 20 }))).toBe(
      "Clicked at 10,20.",
    )
    await tools.call("double_click", { x: 1, y: 2, modifiers: "shift" })
    await tools.call("right_click", { x: 3, y: 4 })
    await tools.call("move", { x: 5, y: 6 })
    await tools.call("drag", { x: 1, y: 1, to_x: 9, to_y: 9 })
    await tools.call("scroll", { direction: "down", amount: 2, x: 7, y: 8 })
    await tools.call("scroll", { direction: "up" })
    await tools.call("type", { text: "hi\n" })
    expect(text(await tools.call("key", { keys: "ctrl-alt-delete" }))).toBe(
      "Pressed ctrl+alt+delete.",
    )
    await tools.call("key", { keys: "Tab", repeat: 3 })
    expect(f.screen.calls).toEqual([
      { action: "left_click", params: { coordinate: [10, 20] } },
      { action: "double_click", params: { coordinate: [1, 2], text: "shift" } },
      { action: "right_click", params: { coordinate: [3, 4] } },
      { action: "mouse_move", params: { coordinate: [5, 6] } },
      {
        action: "left_click_drag",
        params: { start_coordinate: [1, 1], coordinate: [9, 9] },
      },
      {
        action: "scroll",
        params: {
          scroll_direction: "down",
          scroll_amount: 2,
          coordinate: [7, 8],
        },
      },
      {
        action: "scroll",
        params: { scroll_direction: "up", scroll_amount: 3 },
      },
      { action: "type", params: { text: "hi\n" } },
      { action: "key", params: { text: "ctrl+alt+delete" } },
      { action: "key", params: { text: "Tab", repeat: 3 } },
    ])
  })

  it("turns bad input and executor errors into tool errors", async () => {
    const tools = new Tools(fakeDeps().deps, DEMO)
    const noY = await tools.call("click", { x: 1 })
    expect(noY.isError).toBe(true)
    expect(text(noY)).toBe("y is required")
    expect(text(await tools.call("click", { x: "1", y: 2 }))).toBe(
      "x must be a number",
    )
    expect(text(await tools.call("scroll", { direction: "down", x: 1 }))).toBe(
      "give both x and y, or neither",
    )
    const bad = await tools.call("key", { keys: "nosuchkey" })
    expect(bad.isError).toBe(true)
    expect(text(bad)).toContain("unknown key")
  })

  it("finds and clicks controls by name, and text by OCR, through the extras", async () => {
    const f = fakeDeps({
      extras: (a) =>
        ok(
          a === "ocr_find"
            ? '"Save" centre [100, 200] 99%'
            : 'clicked Button "OK"',
        ),
    })
    const tools = new Tools(f.deps, DEMO)
    expect(
      text(
        await tools.call("find_and_click", {
          name: "OK",
          window: "Notepad",
          button: "double",
        }),
      ),
    ).toBe('clicked Button "OK"')
    expect(
      text(await tools.call("find_text", { text: "Save", wait: 2 })),
    ).toContain("centre [100, 200]")
    expect(f.extrasCalls).toEqual([
      ["ui_click", { name: "OK", window: "Notepad", button: "double" }],
      ["ocr_find", { text: "Save", wait: 2 }],
    ])
  })

  it("runs commands in the chosen shell, with the exit code, output and timeout", async () => {
    const f = fakeDeps()
    const tools = new Tools(f.deps, DEMO)
    const r = await tools.call("run", {
      command: "Get-Date",
      timeout_seconds: 30,
      cwd: "C:\\work",
    })
    expect(text(r)).toBe("Exit code 0.\n\nstdout:\nhello")
    const first = f.agent.execs[0]
    expect(first?.argv[0]).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    )
    expect(first?.argv).toContain("-EncodedCommand")
    const script = Buffer.from(first?.argv.at(-1) ?? "", "base64").toString(
      "utf16le",
    )
    expect(script).toBe(PS_BOOTSTRAP)
    expect(script).toContain("2>&1")
    expect(first?.o).toEqual({
      timeoutMs: 30_000,
      cwd: "C:\\work",
      stdin: Buffer.from("Get-Date").toString("base64"),
    })

    await tools.call("run", { command: 'echo "a b" & ver', shell: "cmd" })
    expect(f.agent.execs[1]?.argv).toEqual([
      "C:\\Windows\\System32\\cmd.exe",
      "/d",
      "/s",
      "/c",
      '"chcp 65001 >nul 2>&1 & echo "a b" & ver"',
    ])
    expect(f.agent.execs[1]?.o).toEqual({ timeoutMs: 120_000, verbatim: true })

    f.agent.reply = {
      code: 1,
      stdout: "",
      stderr: "boom",
      ms: 1,
      timedOut: false,
    }
    const failedRun = await tools.call("run", { command: "x", shell: "pwsh" })
    expect(failedRun.isError).toBeUndefined()
    expect(text(failedRun)).toBe("Exit code 1.\n\nstderr:\nboom")
    expect(f.agent.execs[2]?.argv[0]).toBe(
      "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    )

    f.agent.reply = {
      code: 0,
      stdout: "start\n… [5000000 bytes left out] …\nend",
      stderr: "",
      ms: 1,
      timedOut: false,
      omittedBytes: { stdout: 5_000_000, stderr: 0 },
    }
    expect(text(await tools.call("run", { command: "x" }))).toBe(
      "Exit code 0.\n\nThe command wrote too much to keep: 5000000 bytes were left out of the middle of stdout. Redirect output to a file in Windows to keep all of it.\n\nstdout:\nstart\n… [5000000 bytes left out] …\nend",
    )

    f.agent.reply = {
      code: -1,
      stdout: "partial",
      stderr: "",
      ms: 1,
      timedOut: true,
    }
    const late = await tools.call("run", {
      command: "sleep 99",
      timeout_seconds: 2,
    })
    expect(late.isError).toBe(true)
    expect(text(late)).toContain("Timed out after 2 s")
    expect(text(late)).toContain("partial")

    expect(
      text(await tools.call("run", { command: "x", shell: "bash" })),
    ).toContain("shell must be")
  })

  it("tells a missing cwd apart from a missing pwsh", async () => {
    const f = fakeDeps()
    const tools = new Tools(f.deps, DEMO)
    f.agent.spawnFails = (_argv, cwd) => cwd === "C:\\nope"
    for (const shell of ["powershell", "pwsh", "cmd"]) {
      const r = await tools.call("run", {
        command: "x",
        shell,
        cwd: "C:\\nope",
      })
      expect(r.isError).toBe(true)
      expect(text(r)).toBe("cwd C:\\nope doesn't exist in Windows")
    }
    f.agent.spawnFails = (_argv, cwd) => cwd === "C:\\notes.txt"
    expect(
      text(await tools.call("run", { command: "x", cwd: "C:\\notes.txt" })),
    ).toBe("cwd C:\\notes.txt isn't a folder in Windows")

    f.agent.spawnFails = (argv) => argv[0]?.includes("pwsh") === true
    expect(
      text(
        await tools.call("run", {
          command: "x",
          shell: "pwsh",
          cwd: "C:\\work",
        }),
      ),
    ).toContain("PowerShell 7 (pwsh) isn't installed")
    f.agent.spawnFails = (argv) => argv[0]?.endsWith("cmd.exe") === true
    expect(
      text(
        await tools.call("run", {
          command: "x",
          shell: "cmd",
          cwd: "C:\\work",
        }),
      ),
    ).toContain("uv_spawn")
  })

  it("lists folders, copies both ways, and reports status", async () => {
    const dir = realpathSync(mkdtempSync(resolve(tmpdir(), "winvm-mcp-files-")))
    try {
      const f = fakeDeps()
      const tools = new Tools(f.deps, DEMO)
      const l = text(await tools.call("list_files", {}))
      expect(l).toContain("C:\\Users\\Administrator\\Desktop")
      expect(l).toContain("<DIR>  work")
      expect(l).toContain("1,234  notes.txt")
      expect(l).toContain("desktop: C:\\Users\\Administrator\\Desktop")

      mkdirSync(join(dir, "up", "sub"), { recursive: true })
      writeFileSync(join(dir, "up", "a.txt"), "aa")
      writeFileSync(join(dir, "up", "sub", "b.txt"), "bbb")
      const copyProgress: number[] = []
      expect(
        text(
          await tools.call(
            "copy_to_windows",
            {
              mac_path: join(dir, "up"),
              windows_path: "C:\\work\\up",
            },
            {
              signal: new AbortController().signal,
              report: (progress) => {
                copyProgress.push(progress.progress)
                return Promise.resolve()
              },
            },
          ),
        ),
      ).toContain("2 files, 5 bytes")
      expect(copyProgress).toEqual([1, 2])
      expect(f.agent.puts.map(([, g]) => g).sort()).toEqual([
        "C:\\work\\up\\a.txt",
        "C:\\work\\up\\sub\\b.txt",
      ])
      const missing = await tools.call("copy_to_windows", {
        mac_path: join(dir, "nope"),
        windows_path: "C:\\x",
      })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain("doesn't exist on the Mac")

      const got = await tools.call("copy_from_windows", {
        windows_path: "C:\\work\\notes.txt",
        mac_path: join(dir, "notes.txt"),
      })
      expect(text(got)).toContain("12 bytes")
      expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("from windows")

      const st = text(await tools.call("status", {}))
      expect(st).toContain("Instance demo is running.")
      expect(st).toContain(
        "Screen 1920x1080; screenshots 1280x720 (scale 0.6667).",
      )
      expect(st).toContain("Windows: Windows 11 Pro 24H2 (10.0.26100.4349).")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("uses the instance a call names, else its default", async () => {
    const f = fakeDeps({ running: new Set(["demo", "ui"]) })
    const tools = new Tools(f.deps, DEMO)
    await tools.call("click", { x: 1, y: 1, instance: "ui" })
    await tools.call("click", { x: 1, y: 1 })
    expect(f.active).toEqual(["ui", "demo"])
  })
})

describe("the single winvm server", () => {
  const instanceHelp = (tool: {
    inputSchema: { properties?: Readonly<Record<string, unknown>> | undefined }
  }): string => {
    const prop = tool.inputSchema.properties?.instance as
      | { description?: string }
      | undefined
    return prop?.description ?? ""
  }
  const previous = process.env.WINVM_INSTANCE
  beforeEach(() => {
    process.env.WINVM_INSTANCE = "demo"
  })
  afterEach(() => {
    if (previous === undefined) delete process.env.WINVM_INSTANCE
    else process.env.WINVM_INSTANCE = previous
  })

  it("needs instance on every tool but status, and never picks one itself", async () => {
    const f = fakeDeps()
    const tools = new Tools(f.deps)
    for (const input of [{}, { instance: "" }]) {
      const r = await tools.call("click", { x: 1, y: 2, ...input })
      expect(r.isError).toBe(true)
      expect(text(r)).toBe(
        "Say which VM with `instance`: demo (running), ui (stopped). Call status to list them.",
      )
    }
    const unknown = await tools.call("screenshot", { instance: "ghost" })
    expect(unknown.isError).toBe(true)
    expect(text(unknown)).toContain("Instances: demo, ui.")
    expect(text(unknown)).toContain("status lists them")
    expect(f.screen.calls).toEqual([])
    expect(f.active).toEqual([])
    await tools.call("click", { x: 1, y: 2, instance: "demo" })
    expect(f.active).toEqual(["demo"])
  })

  it("lists every instance and whether it runs, and details one", async () => {
    const tools = new Tools(fakeDeps().deps)
    const all = await tools.call("status", {})
    expect(all.isError).toBeUndefined()
    expect(text(all)).toBe(
      [
        "winvm instances on this Mac:",
        "  demo: running",
        "    AI agent access full: also run and the copy tools; Mac folders: ~/winvm-transfer/demo (read, write)",
        "  ui: stopped (start it with winvm start -i ui)",
        "    AI agent access full: also run and the copy tools; Mac folders: ~/winvm-transfer/ui (read, write)",
        "Pass one as `instance` to the other tools.",
        "What AI agents may do is set for each VM. Only the user can change this, in winvm → Settings → AI agents. Don't try to work around it with another tool, the winvm CLI or the settings file; tell the user what you need instead.",
      ].join("\n"),
    )
    expect(text(await tools.call("status", { instance: "demo" }))).toContain(
      "Instance demo is running.",
    )
    const none = new Tools({ ...fakeDeps().deps, instances: () => [] })
    expect(text(await none.call("status", {}))).toContain("no winvm instances")
  })

  it("queues each instance's screen actions apart, so a slow VM doesn't hold up another", async () => {
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    class SlowScreen extends FakeScreen {
      override async run(
        action: string,
        params: Readonly<Record<string, unknown>>,
      ): Promise<Result> {
        await gate
        return await super.run(action, params)
      }
    }
    const slow = new SlowScreen()
    const quick = new FakeScreen()
    const f = fakeDeps({
      running: new Set(["demo", "ui"]),
      screens: { demo: slow, ui: quick },
    })
    const tools = new Tools(f.deps)
    const first = tools.call("click", { x: 1, y: 1, instance: "demo" })
    const second = tools.call("click", { x: 2, y: 2, instance: "demo" })
    const other = await tools.call("click", { x: 3, y: 3, instance: "ui" })
    expect(text(other)).toBe("Clicked at 3,3.")
    expect(quick.calls).toHaveLength(1)
    expect(slow.calls).toEqual([])
    release()
    expect(text(await first)).toBe("Clicked at 1,1.")
    expect(text(await second)).toBe("Clicked at 2,2.")
    expect(slow.calls.map((c) => c.params.coordinate)).toEqual([
      [1, 1],
      [2, 2],
    ])
  })

  it("asks the authorization hook before every call that names an instance", async () => {
    const f = fakeDeps({
      authorize: (_iface, instance, tool) =>
        tool === "run"
          ? { allowed: false, reason: `run isn't allowed on ${instance}` }
          : { allowed: true },
    })
    const tools = new Tools(f.deps)
    const denied = await tools.call("run", {
      instance: "demo",
      command: "whoami",
    })
    expect(denied).toEqual({
      content: [{ type: "text", text: "run isn't allowed on demo" }],
      isError: true,
    })
    expect(f.agent.execs).toEqual([])
    await tools.call("click", { x: 1, y: 1, instance: "demo" })
    await tools.call("status", { instance: "demo" })
    await tools.call("status", {})
    expect(f.authorized).toEqual([
      ["mcp", "demo", "run"],
      ["mcp", "demo", "click"],
      ["mcp", "demo", "status"],
    ])
    const unset = authorizeAgentCall("mcp", "demo", "run", {})
    expect(unset.allowed ? "" : unset.reason).toContain(
      'AI agent access is off for the VM "demo"',
    )
  })

  it("is named winvm, says how to pick a VM, and answers a call without instance with the VMs there are", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const server = createServer(new Tools(fakeDeps().deps), {
      name: "winvm",
      version: "1.2.3",
    })
    await server.connect(serverTransport)
    const client = new Client({ name: "test", version: "1" })
    await client.connect(clientTransport)
    try {
      expect(client.getServerVersion()?.name).toBe("winvm")
      expect(client.getInstructions()).toContain(
        "Every tool except status needs instance",
      )
      expect(client.getInstructions()).not.toContain("outdated")
      const help = (await client.listTools()).tools.map((tool) => [
        tool.name,
        instanceHelp(tool).startsWith("Required"),
      ])
      expect(help).toContainEqual(["click", true])
      expect(help).toContainEqual(["status", false])
      const refused = await client.callTool({
        name: "screenshot",
        arguments: {},
      })
      expect(refused.isError).toBe(true)
      const block = refused.content[0]
      expect(block?.type === "text" ? block.text : "").toContain(
        "demo (running), ui (stopped)",
      )
    } finally {
      await client.close()
      await server.close()
    }
  })

  it("keeps an old winvm-<name> registration working, and says it is outdated", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    const server = createServer(new Tools(fakeDeps().deps, DEMO), {
      name: "winvm-demo",
      version: "1.2.3",
    })
    await server.connect(serverTransport)
    const client = new Client({ name: "test", version: "1" })
    await client.connect(clientTransport)
    try {
      expect(client.getInstructions()).toContain(
        "This registration (winvm-demo) is outdated",
      )
      const listed = (await client.listTools()).tools
      expect(listed.map(instanceHelp)).toContain(
        "The winvm instance (VM) to use; leave it out for demo.",
      )
      const shot = await client.callTool({ name: "screenshot", arguments: {} })
      expect(shot.isError).not.toBe(true)
    } finally {
      await client.close()
      await server.close()
    }
  })
})

describe("helpers", () => {
  it("reads dash-joined combos as plus-joined ones", () => {
    expect(normalizeKeys("ctrl-alt-delete")).toBe("ctrl+alt+delete")
    expect(normalizeKeys("win-r")).toBe("win+r")
    expect(normalizeKeys("ctrl+minus")).toBe("ctrl+minus")
    expect(normalizeKeys("-")).toBe("-")
    expect(normalizeKeys("Return")).toBe("Return")
  })

  it("keeps the start and end of long output", () => {
    const s = `${"a".repeat(100)}${"b".repeat(100)}`
    const c = clip(s, 40)
    expect(c.startsWith("a".repeat(10))).toBe(true)
    expect(c.endsWith("b".repeat(30))).toBe(true)
    expect(c).toContain("160 characters left out")
    expect(clip("short", 40)).toBe("short")
  })

  it("sends a PowerShell script on stdin, so its length and characters survive", () => {
    const decode = (s: string | undefined): string =>
      Buffer.from(s ?? "", "base64").toString("utf8")
    const long = Array.from(
      { length: 600 },
      (_, i) => `Write-Output "line ${String(i)}: héllo 日本 $env:PATH 'q'"`,
    ).join("\n")
    expect(long.length).toBeGreaterThan(20_000)
    for (const shell of ["powershell", "pwsh"]) {
      const { argv, verbatim, stdin } = shellArgv(shell, long)
      expect(verbatim).toBe(false)
      expect(decode(stdin)).toBe(long)
      expect(argv.join(" ").length).toBeLessThan(8_000)
      expect(argv).toEqual(shellArgv(shell, "Get-Date").argv)
    }
    expect(shellArgv("powershell", "").stdin).toBe("")
  })

  it("starts GUI programs instead of waiting on their piped output", () => {
    expect(PS_BOOTSTRAP).toContain("PostCommandLookupAction")
    expect(PS_BOOTSTRAP).toContain(
      "[BitConverter]::ToUInt16($head, $pe + 92) -ne 2",
    )
    expect(PS_BOOTSTRAP).toContain("Start-Process $path $line -PassThru")
    expect(PS_BOOTSTRAP.indexOf("PostCommandLookupAction")).toBeLessThan(
      PS_BOOTSTRAP.indexOf("& $__run"),
    )
  })

  const pwsh = ((found) =>
    found !== null && Bun.spawnSync([found, "-v"]).exitCode === 0
      ? found
      : null)(Bun.which("pwsh"))
  it.skipIf(pwsh === null)(
    "starts a GUI program under PowerShell 7 without breaking Start-Process",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "winvm-gui-"))
      try {
        const gui = join(dir, "fakegui")
        writeFileSync(
          gui,
          `#!/bin/sh\nf="$0.$1"; shift; printf '[%s]' "$@" > "$f.tmp"; mv "$f.tmp" "$f"\n`,
          { mode: 0o755 },
        )
        const fake = PS_BOOTSTRAP.replace(
          "$exe.Extension -ne '.exe') { return }",
          "$exe.Name -ne 'fakegui') { return }",
        ).replace(/ {2}try \{\n {4}\$head[\s\S]*?\} catch \{ return \}\n/, "")
        expect(fake).not.toContain("$head")
        expect(fake).toContain("'fakegui'")
        const command = [
          `& '${gui}' byname 'a b' 'q"x' 'tail\\' ''`,
          `Start-Process '${gui}' -ArgumentList explicit, x -Wait`,
          `(Start-Process '${gui}' -ArgumentList passthru -PassThru).GetType().Name`,
          '"after"',
        ].join("\n")
        const { argv, stdin } = shellArgv("pwsh", command, pwsh ?? "")
        const p = Bun.spawn(
          [
            ...argv.slice(0, -1),
            Buffer.from(fake, "utf16le").toString("base64"),
          ],
          { stdin: Buffer.from(stdin ?? ""), stdout: "pipe", stderr: "pipe" },
        )
        const [code, out, err] = await Promise.all([
          p.exited,
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
        ])
        expect(err).toBe("")
        expect(code).toBe(0)
        expect(out).toMatch(
          /^Started fakegui \(process \d+\); it keeps running\. .*\nProcess\nafter\n$/,
        )
        const args = async (tag: string): Promise<string> => {
          for (
            let i = 0;
            i < 50 && !(await Bun.file(`${gui}.${tag}`).exists());
            i++
          )
            await Bun.sleep(100)
          return readFileSync(`${gui}.${tag}`, "utf8")
        }
        expect(await args("byname")).toBe('[a b][q"x][tail\\][]')
        expect(await args("explicit")).toBe("[x]")
        expect(await args("passthru")).toBe("[]")
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    30_000,
  )

  it("switches cmd to UTF-8 before the command", () => {
    const { argv, verbatim, stdin } = shellArgv("cmd", "echo héllo 日本")
    expect(verbatim).toBe(true)
    expect(stdin).toBeUndefined()
    expect(argv.at(-1)).toBe('"chcp 65001 >nul 2>&1 & echo héllo 日本"')
  })
})

describe("the screen tools through the real executor", () => {
  let dir = ""
  let qmp: FakeQmp
  const sent: unknown[] = []

  beforeEach(async () => {
    dir = mkdtempSync(resolve(tmpdir(), "winvm-mcp-qmp-"))
    qmp = new FakeQmp(join(dir, "qmp.sock"))
    sent.length = 0
    qmp.handler = (cmd) => {
      const args = (cmd.arguments ?? {}) as Record<string, unknown>
      if (cmd.execute === "screendump") {
        const w = 1920
        const h = 1080
        const head = Buffer.from(
          `P6\n${String(w)} ${String(h)}\n255\n`,
          "latin1",
        )
        writeFileSync(
          String(args.filename),
          Buffer.concat([head, Buffer.alloc(w * h * 3, 0x80)]),
        )
      }
      if (cmd.execute === "input-send-event") sent.push(args.events)
      return { return: {} }
    }
    await qmp.listen()
  })

  afterEach(async () => {
    await qmp.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const toolsFor = (screen: Computer): Tools =>
    new Tools(
      {
        presence: () => ({ exists: true, running: true, others: [] }),
        instances: () => [{ name: "t", running: true }],
        ...ALLOW_ALL,
        guest: (name) => ({
          name,
          screen,
          extras: { run: async () => await Promise.resolve(ok()) },
          agent: async () => await Promise.reject(new Error("no agent")),
          agentIfUp: async () => await Promise.resolve(null),
        }),
        active: async (_name, work) => await work,
      },
      { instance: "t", only: false },
    )

  it("scales a 1920x1080 screen to 1280x720 and clicks in its coordinates", async () => {
    const screen = new Computer({ qmp: join(dir, "qmp.sock") } as Paths)
    const tools = toolsFor(screen)
    try {
      const shot = await tools.call("screenshot", {})
      const img = shot.content[0]
      expect(img?.type).toBe("image")
      const png = Buffer.from(img?.type === "image" ? img.data : "", "base64")
      expect(png.readUInt32BE(16)).toBe(1280)
      expect(png.readUInt32BE(20)).toBe(720)
      expect(text(shot)).toContain("scale 0.6667")

      expect(text(await tools.call("click", { x: 640, y: 360 }))).toBe(
        "Clicked at 640,360.",
      )
      const abs = sent.flat() as {
        type: string
        data: { axis?: string; value?: number }
      }[]
      expect(abs.find((e) => e.data.axis === "x")?.data.value).toBe(
        Math.round((960 * 32767) / 1919),
      )
      expect(abs.some((e) => e.type === "btn")).toBe(true)

      const st = text(await tools.call("status", {}))
      expect(st).toContain("Screen 1920x1080; screenshots 1280x720")
      expect(st).toContain("Windows version unknown")
    } finally {
      screen.close()
    }
  })

  it("refuses a point off the screenshot before sending any input", async () => {
    const screen = new Computer({ qmp: join(dir, "qmp.sock") } as Paths)
    const tools = toolsFor(screen)
    try {
      await tools.call("screenshot", {})
      const calls: [string, Record<string, unknown>][] = [
        ["click", { x: 1920, y: 50 }],
        ["double_click", { x: 10, y: 1080 }],
        ["right_click", { x: -3, y: 10 }],
        ["move", { x: 1281, y: 10 }],
        ["drag", { x: 10, y: 10, to_x: 10, to_y: 900 }],
        ["drag", { x: 2000, y: 10, to_x: 10, to_y: 10 }],
        ["scroll", { direction: "down", x: 10, y: 721 }],
      ]
      for (const [name, input] of calls) {
        const r = await tools.call(name, input)
        expect(r.isError).toBe(true)
        expect(text(r)).toContain("off the 1280x720 screenshot")
        expect(text(r)).toContain("x must be 0 to 1279 and y 0 to 719")
        expect(text(r)).toContain("the 1920x1080 screen at 67%")
      }
      expect(sent).toEqual([])

      const drag = await screen.run({
        action: "left_click_drag",
        start_coordinate: [10, 10],
        coordinate: [10, 5000],
      })
      expect(drag.isError).toBe(true)
      const zoom = await screen.run("zoom", { region: [0, 0, 1920, 1080] })
      expect(zoom.isError).toBe(true)
      expect(sent).toEqual([])
    } finally {
      screen.close()
    }
  })

  it("takes the screenshot's last row and column, and one past them, as the edge", async () => {
    const screen = new Computer({ qmp: join(dir, "qmp.sock") } as Paths)
    const tools = toolsFor(screen)
    const last = (): { x: number | undefined; y: number | undefined } => {
      const evs = sent.flat() as { data: { axis?: string; value?: number } }[]
      return {
        x: evs.findLast((e) => e.data.axis === "x")?.data.value,
        y: evs.findLast((e) => e.data.axis === "y")?.data.value,
      }
    }
    try {
      await tools.call("screenshot", {})
      for (const [x, y] of [
        [1279, 719],
        [1280, 720],
        [1279.6, 719.6],
      ] as const) {
        const r = await tools.call("click", { x, y })
        expect(r.isError).toBeUndefined()
        expect(last()).toEqual({ x: 32767, y: 32767 })
      }
      expect((await tools.call("move", { x: -0.4, y: 0 })).isError).toBe(
        undefined,
      )
      expect(last()).toEqual({ x: 0, y: 0 })
      const zoom = await screen.run("zoom", { region: [640, 360, 1280, 720] })
      expect(zoom.isError).toBe(false)
    } finally {
      screen.close()
    }
  })
})

describe("the stdio server", () => {
  it("connects through the official client and stays up for a missing instance", async () => {
    const home = mkdtempSync(resolve(tmpdir(), "winvm-mcp-home-"))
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
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, "mcp", "-i", "nothere"],
      env: { ...getDefaultEnvironment(), WINVM_HOME: home },
      stderr: "pipe",
    })
    const client = new Client({ name: "test", version: "0" })
    try {
      await client.connect(transport)
      expect(client.getServerVersion()?.name).toBe("winvm-nothere")
      expect((await client.listTools()).tools).toHaveLength(16)
      const call = await client.callTool({
        name: "screenshot",
        arguments: {},
      })
      expect(call.isError).toBe(true)
      const block = call.content[0]
      if (block?.type !== "text") throw new Error("tool error returned no text")
      expect(block.text).toContain('no winvm instance named "nothere"')
      expect(transport.pid).not.toBeNull()
    } finally {
      await client.close()
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("serves every instance as winvm without -i, ignoring WINVM_INSTANCE", async () => {
    const home = mkdtempSync(resolve(tmpdir(), "winvm-mcp-home-"))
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
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, "mcp"],
      env: {
        ...getDefaultEnvironment(),
        WINVM_HOME: home,
        WINVM_INSTANCE: "nothere",
      },
      stderr: "pipe",
    })
    const client = new Client({ name: "test", version: "0" })
    try {
      await client.connect(transport)
      expect(client.getServerVersion()?.name).toBe("winvm")
      const call = await client.callTool({
        name: "screenshot",
        arguments: {},
      })
      expect(call.isError).toBe(true)
      const block = call.content[0]
      if (block?.type !== "text") throw new Error("tool error returned no text")
      expect(block.text).toContain("no winvm instances yet")
      const st = (await client.callTool({ name: "status", arguments: {} }))
        .content[0]
      expect(st?.type === "text" ? st.text : "").toContain(
        "no winvm instances on this Mac",
      )
    } finally {
      await client.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
