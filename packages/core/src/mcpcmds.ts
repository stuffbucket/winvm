import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, join, resolve } from "node:path"

import type { Args } from "./args"
import * as mcp from "./mcp"
import { serveHttp } from "./mcphttp"
import { cliEntry } from "./paths"

export const USAGE =
  "usage: winvm mcp                                the MCP server on stdio for every VM (what Claude starts)\n" +
  "       winvm mcp serve -i name [--port 4241]    Streamable HTTP on localhost, for one VM\n" +
  "       winvm mcp install claude-code|claude-desktop [--json]\n" +
  "       winvm mcp uninstall claude-code|claude-desktop [--json]\n" +
  "       winvm mcp migrate [--json]                replace old winvm-<name> servers with winvm\n" +
  "       winvm mcp status [--json]"

export const CLIENTS = ["claude-code", "claude-desktop"] as const
export type ClientId = (typeof CLIENTS)[number]
const CLIENT_NAMES: Readonly<Record<ClientId, string>> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
}

export const SERVER = "winvm"

export type From = "app" | "cli" | "source"

export interface Launch {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly from: From
}

const realpath = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

export function launchFor(o: {
  readonly compiled: boolean
  readonly execPath: string
  readonly entry: string
  readonly env: Readonly<Record<string, string | undefined>>
}): Launch {
  const env: Record<string, string> = {}
  for (const k of ["WINVM_HOME", "WINVM_RUNTIME"]) {
    const v = o.env[k]
    if (v !== undefined && v !== "") env[k] = resolve(v)
  }
  const tail = ["mcp"]
  if (o.compiled) {
    return {
      command: o.execPath,
      args: tail,
      env,
      from: /\.app\/Contents\/MacOS\/[^/]+$/.test(o.execPath) ? "app" : "cli",
    }
  }
  return { command: o.execPath, args: [o.entry, ...tail], env, from: "source" }
}

export function launch(): Launch {
  const compiled = import.meta.path.startsWith("/$bunfs/")
  return launchFor({
    compiled,
    execPath: realpath(process.execPath),
    entry: compiled ? "" : realpath(cliEntry()),
    env: process.env,
  })
}

const FROM_NOTE: Readonly<Record<From, string>> = {
  app: "the winvm app's own CLI",
  cli: "this winvm CLI",
  source: "Bun running this source checkout",
}

const commandLine = (l: Launch): string =>
  [l.command, ...l.args]
    .map((a) => (/[\s"'\\$]/.test(a) ? JSON.stringify(a) : a))
    .join(" ")

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v)

export function readJsonObject(file: string): Json {
  if (!existsSync(file)) return {}
  const text = readFileSync(file, "utf8")
  if (text.trim() === "") return {}
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    throw new Error(
      `${file} isn't valid JSON, so winvm left it alone. Fix it (or move it aside) and try again.`,
    )
  }
  if (!isObject(v))
    throw new Error(
      `${file} doesn't hold a JSON object, so winvm left it alone.`,
    )
  return v
}

const pad = (x: number): string => String(x).padStart(2, "0")
const stamp = (d: Date): string =>
  `${String(d.getFullYear())}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`

export function editJsonFile(
  file: string,
  edit: (o: Json) => boolean,
  now = new Date(),
): { changed: boolean; backup: string | null } {
  const target = existsSync(file) ? realpath(file) : file
  const o = readJsonObject(target)
  if (!edit(o)) return { changed: false, backup: null }
  let backup: string | null = null
  let mode = 0o644
  if (existsSync(target)) {
    mode = statSync(target).mode & 0o777
    backup = `${target}.winvm-backup-${stamp(now)}`
    for (let i = 2; existsSync(backup); i += 1)
      backup = `${target}.winvm-backup-${stamp(now)}-${String(i)}`
    copyFileSync(target, backup)
  }
  const tmp = join(
    dirname(target),
    `.${basename(target)}.winvm-${String(process.pid)}.tmp`,
  )
  try {
    const fd = openSync(tmp, "w", mode)
    try {
      writeSync(fd, `${JSON.stringify(o, null, 2)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, target)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
  return { changed: true, backup }
}

export interface Entry {
  readonly command?: unknown
  readonly args?: unknown
  readonly env?: unknown
}

export function entryMatches(e: Entry | undefined, l: Launch): boolean {
  if (e === undefined) return false
  const env = isObject(e.env) ? e.env : {}
  return (
    e.command === l.command &&
    JSON.stringify(e.args ?? []) === JSON.stringify(l.args) &&
    JSON.stringify(Object.entries(env).sort()) ===
      JSON.stringify(Object.entries(l.env).sort())
  )
}

const servers = (o: Json): Json => (isObject(o.mcpServers) ? o.mcpServers : {})

export function legacyInstance(name: string, e: unknown): string | null {
  const instance = /^winvm-(.+)$/.exec(name)?.[1]
  if (instance === undefined || !isObject(e) || !Array.isArray(e.args))
    return null
  const args: readonly unknown[] = e.args
  const at = args.indexOf("mcp")
  if (at < 0 || at > 1 || args[at + 1] !== "-i" || args[at + 2] !== instance)
    return null
  const program = at === 0 ? e.command : args[0]
  return typeof program === "string" && /(^|\/)winvm(\.ts)?$/.test(program)
    ? instance
    : null
}

const legacyNames = (o: Json): string[] =>
  Object.entries(servers(o))
    .filter(([name, e]) => legacyInstance(name, e) !== null)
    .map(([name]) => name)

export const legacyIn = (config: string): string[] => {
  try {
    return legacyNames(readJsonObject(config))
  } catch {
    return []
  }
}

export const desktopConfigPath = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): string =>
  env.WINVM_CLAUDE_DESKTOP_CONFIG ??
  join(
    homedir(),
    "Library",
    "Application Support",
    "Claude",
    "claude_desktop_config.json",
  )

const desktopAvailable = (config: string): boolean =>
  existsSync(dirname(config)) ||
  existsSync("/Applications/Claude.app") ||
  existsSync(join(homedir(), "Applications", "Claude.app"))

export interface Changed {
  readonly changed: boolean
  readonly backup: string | null
  readonly removed: readonly string[]
}

export function desktopInstall(
  config: string,
  l: Launch,
  now = new Date(),
): Changed {
  let removed: string[] = []
  const r = editJsonFile(
    config,
    (o) => {
      const s = servers(o)
      removed = legacyNames(o)
      if (
        entryMatches(s[SERVER] as Entry | undefined, l) &&
        removed.length === 0
      )
        return false
      s[SERVER] = {
        command: l.command,
        args: [...l.args],
        ...(Object.keys(l.env).length > 0 ? { env: { ...l.env } } : {}),
      }
      for (const name of removed) delete s[name]
      o.mcpServers = s
      return true
    },
    now,
  )
  return { ...r, removed: r.changed ? removed : [] }
}

export function desktopUninstall(config: string, now = new Date()): Changed {
  if (!existsSync(config)) return { changed: false, backup: null, removed: [] }
  let removed: string[] = []
  const r = editJsonFile(
    config,
    (o) => {
      const s = servers(o)
      removed = [
        ...(Object.hasOwn(s, SERVER) ? [SERVER] : []),
        ...legacyNames(o),
      ]
      if (removed.length === 0) return false
      for (const name of removed) delete s[name]
      o.mcpServers = s
      return true
    },
    now,
  )
  return { ...r, removed: r.changed ? removed : [] }
}

export const codeConfigPath = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): string => {
  const dir = env.CLAUDE_CONFIG_DIR
  return dir !== undefined && dir !== ""
    ? join(dir, ".claude.json")
    : join(env.HOME ?? homedir(), ".claude.json")
}

export function findClaude(
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (p: string) => boolean = isExecutable,
): string | null {
  const own = env.WINVM_CLAUDE
  if (own !== undefined && own !== "") return exists(own) ? own : null
  const home = env.HOME ?? homedir()
  const dirs = [
    ...(env.PATH ?? "").split(delimiter),
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".npm-global", "bin"),
    join(home, ".bun", "bin"),
  ]
  for (const d of dirs) {
    if (d === "") continue
    const p = join(d, "claude")
    if (exists(p)) return p
  }
  return null
}

function isExecutable(p: string): boolean {
  try {
    const s = statSync(p)
    return s.isFile() && (s.mode & 0o111) !== 0
  } catch {
    return false
  }
}

export interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type Runner = (argv: readonly string[]) => Ran

export function runnerFor(
  claude: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Runner {
  const path = [
    dirname(claude),
    ...(env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].join(delimiter)
  return (argv) => {
    const r = Bun.spawnSync([claude, ...argv], {
      env: { ...env, PATH: path },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    return {
      code: r.exitCode,
      stdout: r.stdout.toString(),
      stderr: r.stderr.toString(),
    }
  }
}

export const entryIn = (config: string, name: string): Entry | undefined => {
  try {
    return servers(readJsonObject(config))[name] as Entry | undefined
  } catch {
    return undefined
  }
}

const codeRemove = (run: Runner, name: string): void => {
  const r = run(["mcp", "remove", "-s", "user", name])
  if (r.code !== 0)
    throw new Error(
      `claude mcp remove ${name} failed: ${(r.stderr || r.stdout).trim()}`,
    )
}

export function codeInstall(run: Runner, config: string, l: Launch): Changed {
  const have = entryIn(config, SERVER)
  const added = !entryMatches(have, l)
  if (added) {
    if (have !== undefined) codeRemove(run, SERVER)
    const env = Object.entries(l.env).flatMap(([k, v]) => ["-e", `${k}=${v}`])
    const r = run([
      "mcp",
      "add",
      "-s",
      "user",
      SERVER,
      ...env,
      "--",
      l.command,
      ...l.args,
    ])
    if (r.code !== 0)
      throw new Error(`claude mcp add failed: ${(r.stderr || r.stdout).trim()}`)
  }
  const removed = legacyIn(config)
  for (const name of removed) codeRemove(run, name)
  return { changed: added || removed.length > 0, backup: null, removed }
}

export function codeUninstall(run: Runner, config: string): Changed {
  const removed = [
    ...(entryIn(config, SERVER) === undefined ? [] : [SERVER]),
    ...legacyIn(config),
  ]
  for (const name of removed) codeRemove(run, name)
  return { changed: removed.length > 0, backup: null, removed }
}

export interface ClientStatus {
  readonly id: ClientId
  readonly name: string
  readonly available: boolean
  readonly added: boolean
  readonly current: boolean
  readonly config: string
  readonly legacy: readonly string[]
}

export function clientStatus(
  id: ClientId,
  l: Launch,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ClientStatus {
  const config =
    id === "claude-code" ? codeConfigPath(env) : desktopConfigPath(env)
  const e = entryIn(config, SERVER)
  return {
    id,
    name: CLIENT_NAMES[id],
    available:
      id === "claude-code"
        ? findClaude(env) !== null
        : desktopAvailable(config),
    added: e !== undefined,
    current: entryMatches(e, l),
    config,
    legacy: legacyIn(config),
  }
}

function positionals(args: Args): readonly string[] {
  const v = args.flags.get("json")
  return v !== undefined && v !== "true"
    ? [...args.positional, v]
    : args.positional
}

function report(json: boolean, body: Json, text: string): number {
  console.log(json ? JSON.stringify(body) : text)
  return 0
}

function failed(json: boolean, error: string): number {
  if (json) console.log(JSON.stringify({ ok: false, error }))
  else console.error(`::error::${error}`)
  return 1
}

const APPROVALS =
  "Claude Code asks again before winvm's tools run: approvals given to the old winvm-<name> servers don't carry over."

function apply(
  id: ClientId,
  verb: "install" | "uninstall",
  l: Launch,
): Changed & { readonly config: string } {
  if (id === "claude-desktop") {
    const config = desktopConfigPath()
    return {
      ...(verb === "install"
        ? desktopInstall(config, l)
        : desktopUninstall(config)),
      config,
    }
  }
  const config = codeConfigPath()
  const claude = findClaude()
  if (claude === null) {
    if (
      verb === "uninstall" &&
      entryIn(config, SERVER) === undefined &&
      legacyIn(config).length === 0
    )
      return { changed: false, backup: null, removed: [], config }
    throw new Error(
      "Claude Code's `claude` command wasn't found. Install Claude Code, or set WINVM_CLAUDE to its path.",
    )
  }
  const run = runnerFor(claude)
  return {
    ...(verb === "install"
      ? codeInstall(run, config, l)
      : codeUninstall(run, config)),
    config,
  }
}

function change(args: Args, verb: "install" | "uninstall"): number {
  const json = args.flags.has("json")
  const client = positionals(args)[1]
  if (client === undefined || !(CLIENTS as readonly string[]).includes(client))
    return failed(
      json,
      `say which: winvm mcp ${verb} claude-code|claude-desktop`,
    )
  const id = client as ClientId
  const l = launch()
  try {
    const { changed, backup, removed, config } = apply(id, verb, l)
    const restart = id === "claude-desktop" && changed
    const body = {
      ok: true,
      client: id,
      server: SERVER,
      changed,
      removed,
      config,
      backup,
      restart,
      command: l.command,
      args: l.args,
      env: l.env,
      from: l.from,
    }
    const who = CLIENT_NAMES[id]
    const lines: string[] = []
    if (verb === "install") {
      lines.push(
        changed
          ? `Added ${SERVER} to ${who}${id === "claude-code" ? " (user scope, every project)" : ""}.`
          : `${SERVER} is already in ${who}.`,
      )
      lines.push(`  runs: ${commandLine(l)}`)
      lines.push(
        `  (${FROM_NOTE[l.from]}${Object.keys(l.env).length > 0 ? `; with ${Object.keys(l.env).join(", ")}` : ""})`,
      )
      if (removed.length > 0) lines.push(`  replaced: ${removed.join(", ")}`)
      if (removed.length > 0 && id === "claude-code") lines.push(APPROVALS)
    } else {
      lines.push(
        changed
          ? `Removed ${removed.join(", ")} from ${who}.`
          : `${SERVER} isn't in ${who}.`,
      )
    }
    lines.push(`  config: ${config}`)
    if (backup !== null) lines.push(`  backup: ${backup}`)
    if (restart)
      lines.push(
        "Restart Claude Desktop (quit it and open it again) to pick this up.",
      )
    return report(json, body, lines.join("\n"))
  } catch (error) {
    return failed(json, error instanceof Error ? error.message : String(error))
  }
}

export interface Migrated {
  readonly client: ClientId
  readonly removed: readonly string[]
  readonly error: string | null
}

export function migrateAll(
  legacy: (id: ClientId) => readonly string[],
  install: (id: ClientId) => readonly string[],
): Migrated[] {
  return CLIENTS.flatMap((client): Migrated[] => {
    if (legacy(client).length === 0) return []
    try {
      return [{ client, removed: install(client), error: null }]
    } catch (error) {
      return [
        {
          client,
          removed: [],
          error: error instanceof Error ? error.message : String(error),
        },
      ]
    }
  })
}

const DEVELOPMENT = "0.0.0"

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return null
  }
}

export function bundleVersion(
  command: string,
  read: (file: string) => string | null = readText,
): string | null {
  const app = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(command)?.[1]
  if (app === undefined) return null
  const plist = read(join(app, "Contents", "Info.plist"))
  return plist === null
    ? null
    : (/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(
        plist,
      )?.[1] ?? null)
}

export function migrationSkipped(
  l: Launch,
  version: string | null,
): string | null {
  const instead =
    "Claude's settings were left alone; to point Claude at this winvm anyway, run winvm mcp install claude-code (or claude-desktop)."
  if (l.from !== "app")
    return `Skipped: winvm mcp migrate only runs from an installed release of the winvm app, and this is ${FROM_NOTE[l.from]} (${l.command}). ${instead}`
  if (version === null || version === "" || version === DEVELOPMENT)
    return `Skipped: ${l.command} is a development build (version ${version ?? "unknown"}), not an installed release. ${instead}`
  return null
}

function migrate(args: Args): number {
  const l = launch()
  const skipped = migrationSkipped(l, bundleVersion(l.command))
  if (skipped !== null) {
    if (args.flags.has("json"))
      console.log(
        JSON.stringify({ ok: true, server: SERVER, skipped, clients: [] }),
      )
    else console.log(skipped)
    return 0
  }
  const results = migrateAll(
    (id) =>
      legacyIn(id === "claude-code" ? codeConfigPath() : desktopConfigPath()),
    (id) => apply(id, "install", l).removed,
  )
  const ok = results.every((r) => r.error === null)
  const lines =
    results.length === 0
      ? ["Nothing to migrate: no winvm-<name> servers are registered."]
      : results.map((r) =>
          r.error === null
            ? `${CLIENT_NAMES[r.client]}: replaced ${r.removed.join(", ")} with ${SERVER}.`
            : `${CLIENT_NAMES[r.client]}: ${r.error}`,
        )
  if (results.some((r) => r.client === "claude-code" && r.error === null))
    lines.push(APPROVALS)
  if (args.flags.has("json"))
    console.log(JSON.stringify({ ok, server: SERVER, clients: results }))
  else console.log(lines.join("\n"))
  return ok ? 0 : 1
}

function status(args: Args): number {
  const l = launch()
  const clients = CLIENTS.map((id) => clientStatus(id, l))
  const body = {
    server: SERVER,
    command: l.command,
    args: l.args,
    env: l.env,
    from: l.from,
    clients,
  }
  const lines = [`${SERVER} runs: ${commandLine(l)}  (${FROM_NOTE[l.from]})`]
  for (const c of clients) {
    const state = !c.available
      ? "not installed on this Mac"
      : !c.added
        ? `not added; winvm mcp install ${c.id}`
        : c.current
          ? "added"
          : `added, but runs another winvm; winvm mcp install ${c.id} updates it`
    lines.push(`  ${c.name.padEnd(15)} ${state}`)
    if (c.legacy.length > 0)
      lines.push(
        `  ${"".padEnd(15)} outdated: ${c.legacy.join(", ")}; winvm mcp install ${c.id} replaces them`,
      )
  }
  return report(args.flags.has("json"), body, lines.join("\n"))
}

export async function mcpCmd(args: Args): Promise<number> {
  const verb = positionals(args)[0]
  if (verb === undefined) return await mcp.serve(args)
  if (verb === "serve") return await serveHttp(args)
  if (verb === "install" || verb === "uninstall") return change(args, verb)
  if (verb === "migrate") return migrate(args)
  if (verb === "status") return status(args)
  console.error(USAGE)
  return 2
}
