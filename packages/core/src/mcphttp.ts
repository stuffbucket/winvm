import { randomBytes, timingSafeEqual } from "node:crypto"
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { dirname, resolve } from "node:path"

import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server"

import type { Args } from "./args"
import { releaseVersion } from "./identity"
import { createServer, type Deps, realDeps, Tools } from "./mcp"
import { home } from "./paths"

export const DEFAULT_MCP_PORT = 4241
export const MCP_PATH = "/mcp"

export interface HttpMcpInfo {
  readonly url: string
  readonly token: string
  readonly pid: number
  readonly instance: string
  readonly startedAt: string
  readonly version: string
}

export interface HttpMcpHandle {
  readonly info: HttpMcpInfo
  close(): Promise<void>
}

const authorized = (header: string | null, token: string): boolean => {
  if (header === null) return false
  const actual = Buffer.from(header)
  const expected = Buffer.from(`Bearer ${token}`)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

const unauthorized = (): Response =>
  new Response("Authorization required.\n", {
    status: 401,
    headers: { "www-authenticate": "Bearer" },
  })

export function startHttpMcp(o: {
  readonly instance: string
  readonly port: number
  readonly deps?: Deps
  readonly token?: string
}): HttpMcpHandle {
  const token = o.token ?? randomBytes(24).toString("base64url")
  const tools = new Tools(o.deps ?? realDeps(), {
    instance: o.instance,
    only: true,
  })
  const version = releaseVersion()
  const handler = createMcpHandler(
    () =>
      createServer(tools, {
        name: `winvm-${o.instance}`,
        version,
      }),
    {
      legacy: "reject",
      responseMode: "auto",
      onerror: (error) => {
        console.error(`winvm mcp http: ${error.message}`)
      },
    },
  )
  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: o.port,
      fetch: async (request) => {
        const url = new URL(request.url)
        if (url.pathname !== MCP_PATH)
          return new Response("Not found.\n", { status: 404 })
        const rejected =
          hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
          originValidationResponse(request, localhostAllowedOrigins())
        if (rejected !== undefined) return rejected
        if (!authorized(request.headers.get("authorization"), token))
          return unauthorized()
        return await handler.fetch(request)
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/address already in use|EADDRINUSE|port \d+ in use/i.test(message))
      throw new Error(
        `could not start the MCP server on 127.0.0.1:${String(o.port)} because the port is already in use. Stop or move the other service, or pass --port <number>.`,
      )
    throw error
  }
  const info: HttpMcpInfo = {
    url: `http://127.0.0.1:${String(server.port)}${MCP_PATH}`,
    token,
    pid: process.pid,
    instance: o.instance,
    startedAt: new Date().toISOString(),
    version,
  }
  return {
    info,
    close: async () => {
      await handler.close()
      await server.stop(true)
    },
  }
}

export const httpStatePath = (): string => resolve(home(), "mcp-http.json")

export interface HttpMcpOwnership {
  release(): void
}

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function claimHttpMcp(
  state = httpStatePath(),
  pid = process.pid,
): HttpMcpOwnership {
  const lock = `${state}.lock`
  mkdirSync(dirname(lock), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lock, "wx", 0o600)
      writeSync(fd, `${String(pid)}\n`)
      return {
        release: () => {
          closeSync(fd)
          try {
            if (Number(readFileSync(lock, "utf8").trim()) === pid)
              rmSync(lock, { force: true })
          } catch {}
        },
      }
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error
      let owner = 0
      try {
        owner = Number(readFileSync(lock, "utf8").trim())
      } catch {}
      if (Number.isInteger(owner) && owner > 0 && processAlive(owner))
        throw new Error(
          `an MCP HTTP server is already running (pid ${String(owner)})`,
        )
      rmSync(lock, { force: true })
    }
  }
  throw new Error("could not claim the MCP HTTP server state")
}

const writeState = (file: string, info: HttpMcpInfo): void => {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${String(process.pid)}.tmp`
  writeFileSync(temporary, `${JSON.stringify(info, null, 2)}\n`, {
    mode: 0o600,
  })
  renameSync(temporary, file)
}

const removeOwnedState = (file: string): void => {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }
    if (parsed.pid === process.pid) rmSync(file, { force: true })
  } catch {}
}

export const parsePort = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_MCP_PORT
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error(
      `port must be a whole number from 1 to 65535, got "${value}"`,
    )
  return port
}

export async function serveHttp(args: Args): Promise<number> {
  const instance = args.flags.get("instance")
  if (instance === undefined) {
    console.error(
      "::error::say which VM to share: winvm mcp serve -i name [--port 4241]",
    )
    return 2
  }
  const port = parsePort(args.flags.get("port"))
  const state = httpStatePath()
  let ownership: HttpMcpOwnership
  try {
    ownership = claimHttpMcp(state)
  } catch (error) {
    console.error(
      `::error::${error instanceof Error ? error.message : String(error)}`,
    )
    return 1
  }
  let handle: HttpMcpHandle | null = null
  try {
    handle = startHttpMcp({ instance, port })
    writeState(state, handle.info)
    console.log(JSON.stringify(handle.info))
    console.error(
      `winvm mcp: serving instance "${instance}" at ${handle.info.url}`,
    )
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve)
      process.once("SIGTERM", resolve)
    })
    return 0
  } catch (error) {
    console.error(
      `::error::${error instanceof Error ? error.message : String(error)}`,
    )
    return 1
  } finally {
    if (handle !== null) await handle.close()
    removeOwnedState(state)
    ownership.release()
  }
}
