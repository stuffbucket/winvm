import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { admit } from "../src/agentpolicy"
import type { Result } from "../src/cua"
import { callTool, cuaHandler } from "../src/cuacmds"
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
