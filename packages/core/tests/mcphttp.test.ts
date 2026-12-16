import { describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"

import type { DirListing, ExecOptions, ExecResponse } from "../src/agent"
import type { Result } from "../src/cua"
import type { AgentLike, Deps, Guest, ScreenLike } from "../src/mcp"
import { claimHttpMcp, MCP_PATH, parsePort, startHttpMcp } from "../src/mcphttp"
import { ALLOW_ALL } from "./fakes/access"

class FakeAgent implements AgentLike {
  wait: Promise<void> = Promise.resolve()
  aborted = false

  async exec(
    _argv: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResponse> {
    if (options.signal === undefined) await this.wait
    else
      await new Promise<void>((resolve, reject) => {
        this.wait.then(resolve, reject)
        options.signal?.addEventListener(
          "abort",
          () => {
            this.aborted = true
            const reason: unknown = options.signal?.reason
            reject(reason instanceof Error ? reason : new Error(String(reason)))
          },
          { once: true },
        )
      })
    return { code: 0, stdout: "ok\n", stderr: "", ms: 1, timedOut: false }
  }

  list(): Promise<DirListing> {
    return Promise.resolve({
      path: "C:\\",
      parent: null,
      entries: [],
      total: 0,
      places: [],
    })
  }

  mkdir(path: string): Promise<{ path: string }> {
    return Promise.resolve({ path })
  }

  put(): Promise<{ bytes: number; ms: number }> {
    return Promise.resolve({ bytes: 0, ms: 1 })
  }

  stream(): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
    return Promise.resolve({ size: 0, body: new ReadableStream<Uint8Array>() })
  }

  pwsh(): Promise<{
    code: number
    output: string
    ms: number
    timedOut: boolean
  }> {
    return Promise.resolve({
      code: 0,
      output: "Windows 11 Pro 26H2 (10.0.26300.9457)",
      ms: 1,
      timedOut: false,
    })
  }
}

class FakeScreen implements ScreenLike {
  run(): Promise<Result> {
    return Promise.resolve({
      content: [{ type: "text", text: "ok" }],
      isError: false,
      ms: {},
    })
  }

  display(): Promise<{
    native: { width: number; height: number }
    scale: number
    size: { width: number; height: number }
  }> {
    return Promise.resolve({
      native: { width: 1920, height: 1080 },
      scale: 1,
      size: { width: 1920, height: 1080 },
    })
  }

  close(): void {}
}

const deps = (agent: FakeAgent): Deps => {
  const screen = new FakeScreen()
  const guest: Guest = {
    name: "demo",
    screen,
    extras: {
      run: () =>
        Promise.resolve({
          content: [{ type: "text", text: "ok" }],
          isError: false,
          ms: {},
        }),
    },
    agent: () => Promise.resolve(agent),
    agentIfUp: () => Promise.resolve(agent),
  }
  return {
    presence: () => ({ exists: true, running: true, others: [] }),
    instances: () => [
      { name: "demo", running: true },
      { name: "other", running: true },
    ],
    ...ALLOW_ALL,
    guest: () => guest,
    active: async (_name, work) => await work,
  }
}

const connect = async (url: string, token: string): Promise<Client> => {
  const client = new Client(
    { name: "http-test", version: "1" },
    { versionNegotiation: { mode: "auto" } },
  )
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      authProvider: { token: () => Promise.resolve(token) },
    }),
  )
  return client
}

describe("the Streamable HTTP MCP server", () => {
  it("validates its port", () => {
    expect(parsePort(undefined)).toBe(4241)
    expect(parsePort("4242")).toBe(4242)
    expect(() => parsePort("0")).toThrow("1 to 65535")
    expect(() => parsePort("word")).toThrow("whole number")
  })

  it("allows only one process to own the HTTP state", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "winvm-mcp-http-lock-"))
    const state = resolve(dir, "mcp-http.json")
    try {
      const first = claimHttpMcp(state)
      expect(() => claimHttpMcp(state)).toThrow("already running")
      first.release()
      const second = claimHttpMcp(state)
      second.release()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("fails clearly instead of choosing another port", async () => {
    const holder = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("occupied"),
    })
    const port = holder.port
    if (port === undefined) throw new Error("test server has no port")
    try {
      expect(() =>
        startHttpMcp({
          instance: "demo",
          port,
          token: "test-token",
          deps: deps(new FakeAgent()),
        }),
      ).toThrow("port is already in use")
    } finally {
      await holder.stop(true)
    }
  })

  it("binds loopback, requires its token, and serves the official client", async () => {
    const handle = startHttpMcp({
      instance: "demo",
      port: 0,
      token: "test-token",
      deps: deps(new FakeAgent()),
    })
    try {
      expect(new URL(handle.info.url).hostname).toBe("127.0.0.1")
      expect(new URL(handle.info.url).pathname).toBe(MCP_PATH)
      expect(await fetch(handle.info.url, { method: "POST" })).toMatchObject({
        status: 401,
      })
      expect(
        await fetch(handle.info.url, {
          method: "POST",
          headers: {
            authorization: "Bearer test-token",
            origin: "https://example.com",
          },
        }),
      ).toMatchObject({ status: 403 })

      const client = await connect(handle.info.url, handle.info.token)
      expect((await client.listTools()).tools).toHaveLength(16)
      const status = await client.callTool({ name: "status", arguments: {} })
      const block = status.content[0]
      if (block?.type !== "text") throw new Error("status returned no text")
      expect(block.text).toContain("Instance demo is running")
      await client.close()
    } finally {
      await handle.close()
    }
  })

  it("operates only the instance it was started for", async () => {
    const handle = startHttpMcp({
      instance: "demo",
      port: 0,
      token: "scope-token",
      deps: deps(new FakeAgent()),
    })
    const client = await connect(handle.info.url, handle.info.token)
    try {
      expect(client.getServerVersion()?.name).toBe("winvm-demo")
      expect(client.getInstructions()).toContain("and no other")
      for (const [name, args] of [
        ["click", { x: 1, y: 1 }],
        ["status", {}],
      ] as const) {
        const refused = await client.callTool({
          name,
          arguments: { ...args, instance: "other" },
        })
        expect(refused.isError).toBe(true)
        const block = refused.content[0]
        expect(block?.type === "text" ? block.text : "").toContain(
          'only operates the winvm instance "demo", not "other"',
        )
      }
      const own = await client.callTool({
        name: "click",
        arguments: { x: 1, y: 1, instance: "demo" },
      })
      expect(own.isError).not.toBe(true)
    } finally {
      await client.close()
      await handle.close()
    }
  })

  it("cancels the guest command when the HTTP request is aborted", async () => {
    const agent = new FakeAgent()
    agent.wait = new Promise<void>(() => undefined)
    const handle = startHttpMcp({
      instance: "demo",
      port: 0,
      token: "cancel-token",
      deps: deps(agent),
    })
    const client = await connect(handle.info.url, handle.info.token)
    try {
      const controller = new AbortController()
      const call = client.callTool(
        { name: "run", arguments: { command: "Start-Sleep 60" } },
        { signal: controller.signal },
      )
      const caught = call.then(
        () => null,
        (error: unknown) => error,
      )
      for (let turn = 0; turn < 50 && !agent.aborted; turn += 1) {
        if (turn === 5) controller.abort()
        await Bun.sleep(10)
      }
      expect(await caught).toBeInstanceOf(Error)
      expect(agent.aborted).toBe(true)
    } finally {
      await client.close()
      await handle.close()
    }
  })

  it("streams progress on the request before returning its final result", async () => {
    const agent = new FakeAgent()
    let finish = (): void => undefined
    agent.wait = new Promise<void>((resolve) => {
      finish = resolve
    })
    const handle = startHttpMcp({
      instance: "demo",
      port: 0,
      token: "progress-token",
      deps: deps(agent),
    })
    const client = await connect(handle.info.url, handle.info.token)
    try {
      const progress: number[] = []
      const call = client.callTool(
        { name: "run", arguments: { command: "Get-Date" } },
        {
          onprogress: (update) => {
            progress.push(update.progress)
          },
        },
      )
      for (let turn = 0; turn < 50 && progress.length === 0; turn += 1)
        await Bun.sleep(10)
      const streamed = [...progress]
      finish()
      expect((await call).isError).not.toBe(true)
      expect(streamed).toEqual([0])
    } finally {
      await client.close()
      await handle.close()
    }
  })
})
