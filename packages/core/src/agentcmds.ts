import { lstatSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { join, win32 } from "node:path"

import * as agent from "./agent"
import type { Args } from "./args"
import { instanceName } from "./args"
import { refuseFrozen } from "./frozen"
import { pathsFor } from "./paths"
import * as qemu from "./qemu"
import * as qga from "./qga"
import * as watcher from "./watch"

const fail = (msg: string): number => {
  console.error(`::error::${msg}`)
  return 1
}
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export const EXIT_FROZEN = 3

async function preferred(
  name: string,
  args: Args,
): Promise<agent.AgentClient | null> {
  if (args.flags.has("qga") || process.env.WINVM_NO_AGENT === "1") return null
  return await agent.connect(name, { timeoutMs: 1500 })
}

export function execTimeoutMs(args: Args): number {
  const s = Number(args.flags.get("timeout") ?? 900)
  if (!Number.isFinite(s) || s <= 0)
    throw new Error(
      `--timeout wants seconds, got "${args.flags.get("timeout") ?? ""}"`,
    )
  return s * 1000
}

export const TIMED_OUT = 124

export async function exec(
  name: string,
  args: Args,
  program: string,
  rest: readonly string[],
): Promise<qga.ExecResult> {
  const timeoutMs = execTimeoutMs(args)
  const c = await preferred(name, args)
  if (c === null)
    return await qga.exec(pathsFor(name).qga, program, rest, timeoutMs)
  return execResult(await c.exec([program, ...rest], { timeoutMs }), timeoutMs)
}

export function execResult(
  r: agent.ExecResponse,
  timeoutMs: number,
): qga.ExecResult {
  if (!r.timedOut)
    return { exitcode: r.code, stdout: r.stdout, stderr: r.stderr }
  const sep = r.stderr === "" || r.stderr.endsWith("\n") ? "" : "\n"
  return {
    exitcode: TIMED_OUT,
    stdout: r.stdout,
    stderr: `${r.stderr}${sep}::error::guest command timed out after ${String(timeoutMs / 1000)} s and was killed with its process tree\n`,
  }
}

async function qgaReadFile(
  sock: string,
  guestPath: string,
): Promise<Uint8Array> {
  const bytes = await qga.readFile(sock, guestPath)
  if (bytes === null) throw new Error(`guest-file-open ${guestPath} failed`)
  return new Uint8Array(bytes)
}

function positionals(
  args: Args,
  bare: readonly string[] = ["qga"],
): readonly string[] {
  const swallowed = bare
    .map((f) => args.flags.get(f))
    .filter((v) => v !== undefined && v !== "true") as string[]
  return [...swallowed, ...args.positional]
}

function running(name: string): string | null {
  return qemu.isRunning(pathsFor(name))
    ? null
    : `instance "${name}" is not running — \`winvm start -i ${name}\``
}

export async function put(args: Args): Promise<number> {
  const name = instanceName(args)
  const [from, to] = positionals(args)
  if (from === undefined || to === undefined)
    return fail("usage: winvm put [-i name] <host file or folder> <guest path>")
  const notUp = running(name)
  if (notUp !== null) return fail(notUp)
  const t0 = performance.now()
  try {
    const c = await preferred(name, args)
    if (statSync(from).isDirectory()) {
      if (c === null)
        return fail(
          "copying a folder needs the in-guest agent — `winvm agent install`",
        )
      const got = await watcher.whileActive(name, putTree(c, from, to))
      console.log(
        `${from} -> ${to}: ${String(got.files)} files, ${String(got.bytes)} bytes in ${(performance.now() - t0).toFixed(0)} ms (agent)`,
      )
      return 0
    }
    const bytes = statSync(from).size
    await watcher.whileActive<unknown>(
      name,
      c === null
        ? agent.qgaWriteFile(
            pathsFor(name).qga,
            to,
            new Uint8Array(await Bun.file(from).arrayBuffer()),
          )
        : c.putFile(from, to),
    )
    console.log(
      `${from} -> ${to}: ${String(bytes)} bytes in ${(performance.now() - t0).toFixed(0)} ms (${c === null ? "qemu-ga" : "agent"})`,
    )
    return 0
  } catch (error) {
    return fail(msg(error))
  }
}

const TREE_DEPTH = 64
const TREE_ENTRIES = 100_000

type TreeWriter = Pick<agent.AgentClient, "putFile" | "mkdir" | "list">

export async function guestFolder(
  c: Pick<agent.AgentClient, "mkdir" | "list">,
  path: string,
  depth = 0,
): Promise<void> {
  if (depth > TREE_DEPTH) throw new Error(`too many parent folders: ${path}`)
  const exists = async (error: unknown): Promise<void> => {
    if (!(error instanceof agent.AgentError) || error.code !== "exists")
      throw error
    await c.list(path, { limit: 0 })
  }
  try {
    await c.mkdir(path)
  } catch (error) {
    if (!(error instanceof agent.AgentError) || error.code !== "notfound") {
      await exists(error)
      return
    }
    const parent = win32.dirname(path)
    if (parent === path) throw error
    await guestFolder(c, parent, depth + 1)
    await c.mkdir(path).catch(exists)
  }
}

const WINDOWS_BAD_NAME = /[<>:"/\\|?*]|[ .]$/
function hasControlCharacter(name: string): boolean {
  for (let i = 0; i < name.length; i++)
    if (name.charCodeAt(i) < 0x20) return true
  return false
}
const WINDOWS_DEVICE_NAME =
  /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i

export function windowsNameProblem(
  dir: string,
  children: readonly string[],
): string | null {
  const badName = children.find(
    (n) =>
      WINDOWS_BAD_NAME.test(n) ||
      WINDOWS_DEVICE_NAME.test(n) ||
      hasControlCharacter(n),
  )
  if (badName !== undefined)
    return `not a name Windows takes: ${join(dir, badName)}`
  if (new Set(children.map((n) => n.toLowerCase())).size !== children.length)
    return `names differ only by case: ${dir}`
  return null
}

export interface TreeCopyOptions {
  readonly signal?: AbortSignal
  onFile?(files: number, bytes: number, path: string): void | Promise<void>
}

export async function putTree(
  c: TreeWriter,
  from: string,
  to: string,
  options: TreeCopyOptions = {},
): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  let entries = 0
  const copy = async (
    src: string,
    dest: string,
    depth: number,
  ): Promise<void> => {
    options.signal?.throwIfAborted()
    if (depth > TREE_DEPTH)
      throw new Error(
        `folder tree is deeper than ${String(TREE_DEPTH)}: ${src}`,
      )
    const st = lstatSync(src)
    if (st.isSymbolicLink())
      throw new Error(`cannot copy a symbolic link or junction: ${src}`)
    if (st.isDirectory()) {
      const children = readdirSync(src)
      const problem = windowsNameProblem(src, children)
      if (problem !== null) throw new Error(problem)
      entries += children.length
      if (entries > TREE_ENTRIES)
        throw new Error(
          `folder tree holds more than ${String(TREE_ENTRIES)} entries`,
        )
      await guestFolder(c, dest)
      for (const name of children)
        await copy(join(src, name), win32.join(dest, name), depth + 1)
    } else if (st.isFile()) {
      bytes += (await c.putFile(src, dest)).bytes
      files += 1
      await options.onFile?.(files, bytes, src)
    } else {
      throw new Error(`not a regular file or folder: ${src}`)
    }
  }
  await copy(from, to, 0)
  return { files, bytes }
}

export async function get(args: Args): Promise<number> {
  const name = instanceName(args)
  const [from, to] = positionals(args)
  if (from === undefined || to === undefined)
    return fail("usage: winvm get [-i name] <guest file or folder> <host path>")
  const notUp = running(name)
  if (notUp !== null) return fail(notUp)
  const t0 = performance.now()
  try {
    const c = await preferred(name, args)
    const tree = c === null ? null : await folderOf(c, from)
    if (c !== null && tree !== null) {
      const got = await watcher.whileActive(name, getTree(c, tree, to))
      console.log(
        `${from} -> ${to}: ${String(got.files)} files, ${String(got.bytes)} bytes in ${(performance.now() - t0).toFixed(0)} ms (agent)`,
      )
      return 0
    }
    const bytes = await watcher.whileActive(
      name,
      c === null
        ? qgaReadFile(pathsFor(name).qga, from).then(
            async (b) => await Bun.write(to, b),
          )
        : c.getFile(from, to),
    )
    console.log(
      `${from} -> ${to}: ${String(bytes)} bytes in ${(performance.now() - t0).toFixed(0)} ms (${c === null ? "qemu-ga" : "agent"})`,
    )
    return 0
  } catch (error) {
    return fail(msg(error))
  }
}

export async function folderOf(
  c: Pick<agent.AgentClient, "list">,
  path: string,
): Promise<agent.DirListing | null> {
  try {
    return await c.list(path, { hidden: true, limit: FOLDER_LIMIT })
  } catch (error) {
    if (error instanceof agent.AgentError && error.code !== "denied")
      return null
    throw error
  }
}

const FOLDER_LIMIT = 100_000

const UNSAFE_LISTED_NAME = /[/\\]/

export interface GuestEntry {
  readonly guest: string
  readonly relative: readonly string[]
  readonly dir: boolean
}

export async function guestTree(
  c: Pick<agent.AgentClient, "list">,
  l: agent.DirListing,
  signal?: AbortSignal,
): Promise<readonly GuestEntry[]> {
  const out: GuestEntry[] = [{ guest: l.path, relative: [], dir: true }]
  let entries = 0
  const walk = async (
    listing: agent.DirListing,
    relative: readonly string[],
    depth: number,
  ): Promise<void> => {
    signal?.throwIfAborted()
    if (depth > TREE_DEPTH)
      throw new Error(
        `folder tree is deeper than ${String(TREE_DEPTH)}: ${listing.path}`,
      )
    if (listing.total > listing.entries.length)
      throw new Error(
        `${listing.path} holds more than ${String(FOLDER_LIMIT)} entries`,
      )
    entries += listing.entries.length
    if (entries > TREE_ENTRIES)
      throw new Error(
        `folder tree holds more than ${String(TREE_ENTRIES)} entries`,
      )
    for (const e of listing.entries) {
      if (
        e.name === "" ||
        e.name === "." ||
        e.name === ".." ||
        UNSAFE_LISTED_NAME.test(e.name) ||
        e.name.includes("\0")
      )
        throw new Error(`unsafe file name in guest listing: ${e.name}`)
      if (e.link === true)
        throw new Error(
          `cannot copy a symbolic link or junction: ${win32.join(listing.path, e.name)}`,
        )
    }
    for (const e of listing.entries) {
      const guest = win32.join(listing.path, e.name)
      const rel = [...relative, e.name]
      out.push({ guest, relative: rel, dir: e.dir })
      if (e.dir)
        await walk(
          await c.list(guest, { hidden: true, limit: FOLDER_LIMIT }),
          rel,
          depth + 1,
        )
    }
  }
  await walk(l, [], 0)
  return out
}

export async function getTree(
  c: Pick<agent.AgentClient, "list" | "getFile">,
  l: agent.DirListing,
  to: string,
  options: TreeCopyOptions = {},
): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  for (const e of await guestTree(c, l, options.signal)) {
    options.signal?.throwIfAborted()
    const dest = join(to, ...e.relative)
    if (e.dir) {
      try {
        if (lstatSync(dest).isSymbolicLink())
          throw new Error(`cannot copy into a symbolic link: ${dest}`)
      } catch (error) {
        if ((error as { code?: string }).code !== "ENOENT") throw error
      }
      mkdirSync(dest, { recursive: true })
    } else {
      bytes += await c.getFile(e.guest, dest)
      files += 1
      await options.onFile?.(files, bytes, e.guest)
    }
  }
  return { files, bytes }
}

const pad2 = (n: number): string => String(n).padStart(2, "0")
const stamp = (ms: number | null): string => {
  if (ms === null) return "                "
  const d = new Date(ms)
  return `${String(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatListing(l: agent.DirListing): string {
  const lines = [l.path]
  for (const e of l.entries) {
    const size = e.dir
      ? "<DIR>"
      : e.size === null
        ? "?"
        : e.size.toLocaleString("en-US")
    lines.push(`  ${stamp(e.modified)}  ${size.padStart(15)}  ${e.name}`)
  }
  if (l.entries.length === 0) lines.push("  (empty)")
  if (l.total > l.entries.length)
    lines.push(`  … ${String(l.total - l.entries.length)} more (--limit N)`)
  return lines.join("\n")
}

export const formatPlaces = (l: agent.DirListing): string =>
  l.places.map((p) => `  ${p.kind.padEnd(10)} ${p.path}`).join("\n")

export async function dir(args: Args): Promise<number> {
  const name = instanceName(args)
  const json = args.flags.has("json")
  const [path] = positionals(args, ["json", "all", "places"])
  const failed = (error: string, code: string | null): number => {
    if (!json) return fail(error)
    console.log(JSON.stringify({ error, code }))
    return 1
  }
  const notUp = running(name)
  if (notUp !== null) return failed(notUp, "notrunning")
  const limit = args.flags.get("limit")
  try {
    const c = await agent.ensure(name)
    const l = await c.list(path ?? "", {
      hidden: args.flags.has("all"),
      ...(limit === undefined ? {} : { limit: Number(limit) }),
    })
    console.log(
      json
        ? JSON.stringify(l)
        : args.flags.has("places")
          ? formatPlaces(l)
          : formatListing(l),
    )
    return 0
  } catch (error) {
    return failed(
      msg(error),
      error instanceof agent.AgentError ? error.code : null,
    )
  }
}

interface Changed {
  readonly result: agent.FsPathResult | agent.FsDeleteResult
  readonly text: string
}

async function changeFiles(
  args: Args,
  o: {
    readonly usage: string
    readonly bare?: readonly string[]
    readonly paths: (n: number) => boolean
  },
  act: (c: agent.AgentClient, paths: readonly string[]) => Promise<Changed>,
): Promise<number> {
  const name = instanceName(args)
  const json = args.flags.has("json")
  const paths = positionals(args, ["json", ...(o.bare ?? [])])
  const failed = (error: string, code: string | null): number => {
    if (!json) return fail(error)
    console.log(JSON.stringify({ error, code }))
    return 1
  }
  if (!o.paths(paths.length)) return failed(`usage: ${o.usage}`, "bad")
  const notUp = running(name)
  if (notUp !== null) return failed(notUp, "notrunning")
  try {
    const c = await agent.ensure(name)
    const done = await watcher.whileActive(name, act(c, paths))
    console.log(json ? JSON.stringify(done.result) : done.text)
    return 0
  } catch (error) {
    return failed(
      msg(error),
      error instanceof agent.AgentError ? error.code : null,
    )
  }
}

const trimSep = (p: string): string => p.replace(/(?<=[^:\\/])[\\/]+$/, "")

export async function destination(
  c: agent.AgentClient,
  from: string,
  to: string,
): Promise<string> {
  let l: agent.DirListing
  try {
    l = await c.list(to, { limit: 0 })
  } catch (error) {
    if (
      error instanceof agent.AgentError &&
      (error.code === "notfound" || error.code === "notdir")
    )
      return to
    throw error
  }
  if (trimSep(l.path).toLowerCase() === trimSep(from).toLowerCase()) return to
  const name =
    from
      .split(/[\\/]/)
      .filter((p) => p !== "")
      .pop() ?? from
  const sep = l.path.includes("\\") || !l.path.includes("/") ? "\\" : "/"
  return `${trimSep(l.path)}${l.path.endsWith(sep) ? "" : sep}${name}`
}

export async function mkdir(args: Args): Promise<number> {
  return await changeFiles(
    args,
    {
      usage: "winvm mkdir [-i name] <guest path> [--json]",
      paths: (n) => n === 1,
    },
    async (c, [path]) => {
      const r = await c.mkdir(path ?? "")
      return { result: r, text: `created ${r.path}` }
    },
  )
}

export async function mv(args: Args): Promise<number> {
  return await changeFiles(
    args,
    {
      usage: "winvm mv [-i name] <guest path> <new path or folder> [--json]",
      paths: (n) => n === 2,
    },
    async (c, [from = "", to = ""]) => {
      const r = await c.rename(from, await destination(c, from, to))
      return { result: r, text: `${from} -> ${r.path}` }
    },
  )
}

export async function cp(args: Args): Promise<number> {
  return await changeFiles(
    args,
    {
      usage: "winvm cp [-i name] <guest path> <new path or folder> [--json]",
      paths: (n) => n === 2,
    },
    async (c, [from = "", to = ""]) => {
      const r = await c.copy(from, await destination(c, from, to))
      return { result: r, text: `${from} -> ${r.path}` }
    },
  )
}

export async function rm(args: Args): Promise<number> {
  const recycle = !args.flags.has("permanently")
  return await changeFiles(
    args,
    {
      usage: "winvm rm [-i name] <guest path>... [--permanently] [--json]",
      bare: ["permanently"],
      paths: (n) => n > 0,
    },
    async (c, paths) => {
      const r = await c.remove(paths, { recycle })
      const items = `${String(r.deleted)} ${r.deleted === 1 ? "item" : "items"}`
      return {
        result: r,
        text: recycle
          ? `moved ${items} to the Recycle Bin`
          : `deleted ${items}`,
      }
    },
  )
}

export async function launch(args: Args): Promise<number> {
  const name = instanceName(args)
  const argv = args.rest.length > 0 ? args.rest : positionals(args)
  if (argv.length === 0)
    return fail("usage: winvm launch [-i name] -- <program> [args...]")
  const notUp = running(name)
  if (notUp !== null) return fail(notUp)
  watcher.touchActivity(name)
  try {
    const c = await preferred(name, args)
    if (c !== null) {
      console.log(`pid ${String((await c.launch(argv)).pid)}`)
      return 0
    }
    const r = await agent.qgaLaunch(name, argv)
    if (r.exitcode !== 0)
      return fail(
        `could not launch in the user's session: ${(r.stderr || r.stdout).trim()}`,
      )
    console.log(r.stdout.trim())
    return 0
  } catch (error) {
    return fail(msg(error))
  }
}

export async function agentCmd(args: Args): Promise<number> {
  const name = instanceName(args)
  const sub = args.positional[0] ?? "status"
  const p = pathsFor(name)
  if (sub === "install") {
    const notUp = running(name)
    if (notUp !== null) return fail(notUp)
    try {
      await watcher.whileActive(
        name,
        agent.install(name, {
          log: (l) => {
            console.log(l)
          },
        }),
      )
      return 0
    } catch (error) {
      return fail(msg(error))
    }
  }
  if (sub === "status") {
    const s = agent.readState(p)
    const c = s === null ? null : await agent.connect(name, { timeoutMs: 3000 })
    const health = c === null ? null : await c.health().catch(() => null)
    if (args.flags.has("json")) {
      console.log(
        JSON.stringify(
          {
            instance: name,
            installed: s !== null,
            hostPort: s?.hostPort ?? null,
            health,
            expectedVersion: agent.AGENT_VERSION,
          },
          null,
          2,
        ),
      )
      return health === null ? 1 : 0
    }
    if (s === null) {
      console.log(
        `instance "${name}": no agent — \`winvm agent install -i ${name}\``,
      )
      return 1
    }
    if (health === null) {
      console.log(
        `instance "${name}": agent not answering on 127.0.0.1:${String(s.hostPort)}${qemu.isRunning(p) ? "" : " (instance not running)"}`,
      )
      return 1
    }
    console.log(
      `instance "${name}": agent v${String(health.version)} pid ${String(health.pid)} ${health.arch} session ${String(health.session)}, ` +
        `127.0.0.1:${String(s.hostPort)} -> guest :${String(agent.GUEST_PORT)}, up ${(health.uptimeMs / 1000).toFixed(0)} s`,
    )
    if (health.version !== agent.AGENT_VERSION)
      console.log(
        `  out of date: this winvm expects v${String(agent.AGENT_VERSION)}; \`winvm agent -i ${name} connect\` updates it`,
      )
    return 0
  }
  if (sub === "connect") return await connectCmd(name, args)
  return fail(
    "usage: winvm agent [-i name] install | status [--json] | connect [--json]",
  )
}

/**
 * `agent connect [--json]`: make sure the agent is current and answering
 * (installing or updating it if not), then print how to reach it:
 * `{"url": "http://127.0.0.1:PORT", "token": …, "version": N}`. For a client
 * that calls the agent itself, many times (the app: a live resize, the
 * meters, the Files window), where this command would cost a process start
 * each time. Mirrors `winvm terminal --connect`.
 *
 * A paused or asleep guest is refused at once with EXIT_FROZEN: no waiting on
 * an agent that cannot answer, and never a reinstall.
 */
async function connectCmd(name: string, args: Args): Promise<number> {
  const notUp = running(name)
  if (notUp !== null) return fail(notUp)
  try {
    await refuseFrozen(name)
  } catch (error) {
    fail(msg(error))
    return EXIT_FROZEN
  }
  try {
    const c = await agent.ensure(name, {
      log: (l) => {
        console.error(l)
      },
    })
    const health = await c.health()
    const s = agent.readState(pathsFor(name))
    if (s === null || s.hostPort === null)
      throw new Error("the agent has no host port")
    const info = {
      url: `http://127.0.0.1:${String(s.hostPort)}`,
      token: s.token,
      version: health.version,
    }
    console.log(
      args.flags.has("json")
        ? JSON.stringify(info)
        : `${info.url}\ntoken: ${info.token}\nagent v${String(info.version)}`,
    )
    return 0
  } catch (error) {
    return fail(`could not reach the agent in "${name}": ${msg(error)}`)
  }
}
