import { statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"

import type { CuaExtra, McpTool } from "./agentnames"
import type { Args } from "./args"
import { isValidInstanceName } from "./args"
import type { ActionName } from "./cua"
import { listInstances, home as stateDir } from "./paths"
import { loadSection, settingsPath, writeSection } from "./settings"
import { configDir, dataDir } from "./xdg"

type Env = Readonly<Record<string, string | undefined>>

export const LEVELS = ["off", "observe", "interact", "full"] as const
export type Level = (typeof LEVELS)[number]

export const IFACES = ["mcp", "cua"] as const
export type Iface = (typeof IFACES)[number]

export const OPS = ["read", "write"] as const
export type Op = (typeof OPS)[number]

export type CuaAction = ActionName | CuaExtra | "info"

interface ActionOf {
  readonly mcp: McpTool
  readonly cua: CuaAction
}

type Needed = Exclude<Level, "off">

export const REQUIRES: {
  readonly [I in Iface]: Readonly<Record<ActionOf[I], Needed>>
} = {
  mcp: {
    screenshot: "observe",
    find_text: "observe",
    list_files: "observe",
    status: "observe",
    click: "interact",
    double_click: "interact",
    right_click: "interact",
    move: "interact",
    drag: "interact",
    scroll: "interact",
    type: "interact",
    key: "interact",
    find_and_click: "interact",
    run: "full",
    copy_to_windows: "full",
    copy_from_windows: "full",
  },
  cua: {
    screenshot: "observe",
    zoom: "observe",
    cursor_position: "observe",
    wait: "observe",
    ui_find: "observe",
    ocr_find: "observe",
    info: "observe",
    left_click: "interact",
    right_click: "interact",
    middle_click: "interact",
    double_click: "interact",
    triple_click: "interact",
    left_click_drag: "interact",
    mouse_move: "interact",
    left_mouse_down: "interact",
    left_mouse_up: "interact",
    scroll: "interact",
    type: "interact",
    key: "interact",
    hold_key: "interact",
    ui_click: "interact",
  },
}

export const MAC_PATHS: Readonly<
  Partial<Record<McpTool, { readonly key: string; readonly op: Op }>>
> = {
  copy_to_windows: { key: "mac_path", op: "read" },
  copy_from_windows: { key: "mac_path", op: "write" },
}

export interface Folder {
  readonly path: string
  readonly ops: readonly Op[]
}

export interface Layer {
  readonly mcp?: Level
  readonly cua?: Level
  readonly folders: readonly Folder[]
}

export interface Policy {
  readonly winvm: Layer
  readonly instances: Readonly<Record<string, Layer>>
}

export const EMPTY_POLICY: Policy = { winvm: { folders: [] }, instances: {} }

export type Source = "built-in" | "winvm" | "instance"

export interface Denial {
  readonly allowed: false
  readonly reason: string
}

export interface Grant {
  readonly allowed: true
  readonly level: Level
}

export interface MacGrant {
  readonly allowed: true
  readonly root: string
  readonly rule: string
  readonly relative: string
  readonly op: Op
  readonly from: Source
  readonly protectedByMacOS: boolean
  readonly protectedFolders: readonly MacOSProtected[]
}

export type Decision = Grant | Denial
export type MacDecision = MacGrant | Denial
export type Check = (Grant & { readonly mac: MacGrant | null }) | Denial

const IFACE_NAME: Readonly<Record<Iface, string>> = {
  mcp: "MCP",
  cua: "cua",
}

const ACTION_WORD: Readonly<Record<Iface, string>> = {
  mcp: "tool",
  cua: "action",
}

const rank = (l: Level): number => LEVELS.indexOf(l)

const isLevel = (v: unknown): v is Level =>
  typeof v === "string" && (LEVELS as readonly string[]).includes(v)

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const ONLY_USER =
  "Only the user can change this, in winvm → Settings → AI agents. Don't try to work around it with another tool, the winvm CLI or the settings file; tell the user what you need instead."

function homeOf(env: Env): string {
  const h = env.HOME
  return h !== undefined && h !== "" && isAbsolute(h) ? resolve(h) : homedir()
}

const parts = (abs: string): readonly string[] =>
  abs.split("/").filter((c) => c !== "")

const fold = (c: string): string => c.normalize("NFC").toLowerCase()

const under = (path: readonly string[], root: readonly string[]): boolean =>
  root.length <= path.length &&
  root.every((c, i) => fold(c) === fold(path[i] ?? ""))

const tilde = (path: string): boolean => path === "~" || path.startsWith("~/")

function isPlain(path: string): boolean {
  if (path.includes("\0") || !(tilde(path) || path.startsWith("/")))
    return false
  const body = path.slice(tilde(path) ? 2 : 1)
  return (
    body === "" ||
    body.split("/").every((c) => c !== "" && c !== "." && c !== "..")
  )
}

const expand = (path: string, env: Env): readonly string[] =>
  tilde(path) ? [...parts(homeOf(env)), ...parts(path.slice(1))] : parts(path)

export const transferFolder = (instance: string): string =>
  `~/winvm-transfer/${instance}`

const SYSTEM = [
  "/System",
  "/Library",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/private",
  "/var",
  "/tmp",
  "/dev",
  "/opt",
  "/cores",
  "/Applications",
  "/Network",
] as const

const ICLOUD = "~/Library/Mobile Documents/com~apple~CloudDocs"

export const MACOS_PROTECTED = [
  "~/Desktop",
  "~/Documents",
  "~/Downloads",
  ICLOUD,
  "/Volumes",
] as const
export type MacOSProtected = (typeof MACOS_PROTECTED)[number]

interface HardDeny {
  readonly root: readonly string[]
  readonly why: string
  readonly except?: readonly string[]
}

function hardDenies(env: Env): readonly HardDeny[] {
  const at = (p: string): readonly string[] => expand(p, env)
  const fromEnv = (v: string): readonly string[] => {
    const set = env[v]
    return set !== undefined && set !== "" && isAbsolute(set)
      ? [resolve(set)]
      : []
  }
  return [
    { root: parts(stateDir()), why: "winvm's own state" },
    { root: parts(configDir(env)), why: "winvm's settings" },
    { root: parts(dataDir(env)), why: "winvm's data" },
    ...[
      "~/.config",
      "~/.local",
      "~/.cache",
      ...[
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
      ].flatMap(fromEnv),
    ].map((p) => ({ root: at(p), why: "an XDG folder" })),
    ...[
      "~/.claude",
      "~/.claude.json",
      "~/Library/Application Support/Claude",
      ...fromEnv("CLAUDE_CONFIG_DIR"),
    ].map((p) => ({ root: at(p), why: "Claude's settings" })),
    { root: at("~/.ssh"), why: "SSH keys" },
    { root: at("~/Library"), why: "your Library folder", except: at(ICLOUD) },
    ...SYSTEM.map((p) => ({
      root: parts(p),
      why: "a system folder",
      except: parts(homeOf(env)),
    })),
  ]
}

function hardDenied(path: readonly string[], env: Env): string | null {
  if (path.some((c) => c.startsWith("."))) return "hidden files and folders are"
  for (const d of hardDenies(env))
    if (
      under(path, d.root) &&
      (d.except === undefined || !under(path, d.except))
    )
      return `${d.why} is`
  return null
}

const reachable = (path: readonly string[], env: Env): boolean =>
  under(path, parts(homeOf(env))) || fold(path[0] ?? "") === "volumes"

const isMacOSProtected = (path: readonly string[], env: Env): boolean =>
  MACOS_PROTECTED.some((p) => under(path, expand(p, env)))

const protectedAround = (
  path: readonly string[],
  env: Env,
): readonly MacOSProtected[] =>
  MACOS_PROTECTED.filter((p) => {
    const root = expand(p, env)
    return under(path, root) || under(root, path)
  })

function parseFolder(
  v: unknown,
  where: string,
  instance: string | null,
  env: Env,
): Folder | string {
  if (!isRecord(v) || typeof v.path !== "string" || !Array.isArray(v.ops))
    return `${where} is {"path": "~/folder", "ops": ["read", "write"]}`
  const extra = Object.keys(v).find((k) => k !== "path" && k !== "ops")
  if (extra !== undefined) return `${where} has an unknown key "${extra}"`
  const ops = v.ops as unknown[]
  if (
    ops.some((o) => !(OPS as readonly unknown[]).includes(o)) ||
    new Set(ops).size !== ops.length
  )
    return `${where}.ops lists each of ${OPS.join(", ")} at most once`
  const path = v.path
  if (!isPlain(path))
    return `${where}.path is an absolute path or starts with ~/, without . or .. parts`
  const abs = expand(path, env)
  const denied = hardDenied(abs, env)
  if (denied !== null)
    return `${where}.path ${path}: ${denied} always off-limits to agents`
  if (!reachable(abs, env))
    return `${where}.path ${path} is outside your home folder and /Volumes, which agent copies can't reach`
  if (instance !== null && isMacOSProtected(abs, env))
    return `${where}.path ${path} is a folder macOS protects; it can only be allowed for every VM ("winvm"), not for "${instance}" alone`
  return { path, ops: ops as Op[] }
}

function parseLayer(
  v: unknown,
  where: string,
  instance: string | null,
  env: Env,
): Layer | string {
  if (!isRecord(v)) return `${where} is an object`
  const extra = Object.keys(v).find(
    (k) => k !== "mcp" && k !== "cua" && k !== "folders",
  )
  if (extra !== undefined) return `${where} has an unknown key "${extra}"`
  for (const i of IFACES)
    if (v[i] !== undefined && !isLevel(v[i]))
      return `${where}.${i} is one of ${LEVELS.join(", ")}`
  const mcp = isLevel(v.mcp) ? v.mcp : undefined
  const cua = isLevel(v.cua) ? v.cua : undefined
  const raw = v.folders ?? []
  if (!Array.isArray(raw)) return `${where}.folders is a list`
  const folders: Folder[] = []
  for (const [i, f] of raw.entries()) {
    const got = parseFolder(f, `${where}.folders[${String(i)}]`, instance, env)
    if (typeof got === "string") return got
    folders.push(got)
  }
  return {
    ...(mcp === undefined ? {} : { mcp }),
    ...(cua === undefined ? {} : { cua }),
    folders,
  }
}

export function parsePolicy(
  raw: unknown,
  env: Env = process.env,
): Policy | string {
  if (raw === null) return EMPTY_POLICY
  if (!isRecord(raw)) return "agents is an object"
  const extra = Object.keys(raw).find((k) => k !== "winvm" && k !== "instances")
  if (extra !== undefined) return `agents has an unknown key "${extra}"`
  const winvm = parseLayer(raw.winvm ?? {}, "agents.winvm", null, env)
  if (typeof winvm === "string") return winvm
  const rawInstances = raw.instances ?? {}
  if (!isRecord(rawInstances)) return "agents.instances is an object"
  const instances: Record<string, Layer> = {}
  for (const [name, v] of Object.entries(rawInstances)) {
    if (!isValidInstanceName(name))
      return `agents.instances has "${name}", which isn't an instance name`
    const layer = parseLayer(v, `agents.instances.${name}`, name, env)
    if (typeof layer === "string") return layer
    instances[name] = layer
  }
  return { winvm, instances }
}

export interface Loaded {
  readonly policy: Policy
  readonly error: string | null
}

let cached: {
  readonly key: string
  readonly raw: ReturnType<typeof loadSection>
} | null = null

function stamp(file: string): string | null {
  try {
    const s = statSync(file, { bigint: true, throwIfNoEntry: false })
    return s === undefined
      ? `${file}\0none`
      : `${file}\0${String(s.ino)}:${String(s.size)}:${String(s.mtimeNs)}:${String(s.ctimeNs)}`
  } catch {
    return null
  }
}

export function loadPolicy(env: Env = process.env): Loaded {
  const file = settingsPath(env)
  const key = stamp(file)
  const raw =
    key !== null && cached?.key === key
      ? cached.raw
      : loadSection("agents", env)
  cached = key === null ? null : { key, raw }
  if ("error" in raw)
    return { policy: EMPTY_POLICY, error: `${raw.error}; every agent is off` }
  const policy = parsePolicy(raw.value, env)
  return typeof policy === "string"
    ? {
        policy: EMPTY_POLICY,
        error: `${file}: ${policy}; every agent is off until it's fixed`,
      }
    : { policy, error: null }
}

export function levelIn(
  policy: Policy,
  iface: Iface,
  instance: string | null,
): { readonly level: Level; readonly from: Source } {
  const own =
    instance === null ? undefined : policy.instances[instance]?.[iface]
  if (own !== undefined) return { level: own, from: "instance" }
  const wide = policy.winvm[iface]
  return wide === undefined
    ? { level: "off", from: "built-in" }
    : { level: wide, from: "winvm" }
}

export interface Rule extends Folder {
  readonly from: Source
}

export function rulesIn(policy: Policy, instance: string): readonly Rule[] {
  return [
    { path: transferFolder(instance), ops: OPS, from: "built-in" },
    ...policy.winvm.folders.map((f) => ({ ...f, from: "winvm" as const })),
    ...(policy.instances[instance]?.folders ?? []).map((f) => ({
      ...f,
      from: "instance" as const,
    })),
  ]
}

const badInstance = (instance: string): Denial => ({
  allowed: false,
  reason: `"${instance}" isn't an instance name`,
})

const broken = (loaded: Loaded): Denial | null =>
  loaded.error === null
    ? null
    : { allowed: false, reason: `${loaded.error}. ${ONLY_USER}` }

function gate(
  loaded: Loaded,
  iface: Iface,
  instance: string,
  needs: Needed,
  what: string,
): Decision {
  const bad = broken(loaded)
  if (bad !== null) return bad
  if (!isValidInstanceName(instance)) return badInstance(instance)
  const { level } = levelIn(loaded.policy, iface, instance)
  if (rank(level) >= rank(needs)) return { allowed: true, level }
  return {
    allowed: false,
    reason:
      level === "off"
        ? `AI agent access is off for the VM "${instance}" (${IFACE_NAME[iface]}), so ${what} was refused. ${ONLY_USER}`
        : `${what} was refused on the VM "${instance}": it needs ${needs} access, and AI agents have ${level} access there (${IFACE_NAME[iface]}). ${ONLY_USER}`,
  }
}

function decide(
  loaded: Loaded,
  iface: Iface,
  instance: string,
  action: string,
): Decision {
  const table: Readonly<Record<string, Needed>> = REQUIRES[iface]
  const needs = Object.hasOwn(table, action) ? table[action] : undefined
  if (needs === undefined)
    return (
      broken(loaded) ?? {
        allowed: false,
        reason: `"${action}" isn't a ${IFACE_NAME[iface]} ${ACTION_WORD[iface]} winvm knows, so it's off`,
      }
    )
  return gate(
    loaded,
    iface,
    instance,
    needs,
    `the ${action} ${ACTION_WORD[iface]}`,
  )
}

function decideMac(
  loaded: Loaded,
  instance: string,
  path: string,
  op: Op,
  env: Env,
): MacDecision {
  const bad = broken(loaded)
  if (bad !== null) return bad
  if (!isValidInstanceName(instance)) return badInstance(instance)
  if (!isPlain(path))
    return {
      allowed: false,
      reason: `"${path}" isn't a plain Mac path: give an absolute path (~/ allowed) without . or .. parts`,
    }
  const abs = expand(path, env)
  const denied = hardDenied(abs, env)
  if (denied !== null)
    return {
      allowed: false,
      reason: `${path}: ${denied} always off-limits to AI agents, whatever the settings. Don't try to work around it; tell the user what you need instead.`,
    }
  const protectedByMacOS = isMacOSProtected(abs, env)
  let best: { readonly rule: Rule; readonly root: readonly string[] } | null =
    null
  for (const rule of rulesIn(loaded.policy, instance)) {
    if (protectedByMacOS && rule.from === "instance") continue
    const root = expand(rule.path, env)
    if (under(abs, root) && (best === null || root.length >= best.root.length))
      best = { rule, root }
  }
  const verb = op === "read" ? "read from" : "write to"
  if (best === null)
    return {
      allowed: false,
      reason: `AI agents may not ${verb} ${path} for the VM "${instance}"; its transfer folder is ${transferFolder(instance)}. ${ONLY_USER}`,
    }
  if (!best.rule.ops.includes(op))
    return {
      allowed: false,
      reason: `AI agents may not ${verb} ${best.rule.path} for the VM "${instance}". ${ONLY_USER}`,
    }
  return {
    allowed: true,
    root: `/${best.root.join("/")}`,
    rule: best.rule.from === "built-in" ? "transfer" : best.rule.path,
    relative: abs.slice(best.root.length).join("/"),
    op,
    from: best.rule.from,
    protectedByMacOS,
    protectedFolders: protectedAround(abs, env),
  }
}

export function authorize(
  iface: Iface,
  instance: string,
  action: string,
  env: Env = process.env,
): Decision {
  return decide(loadPolicy(env), iface, instance, action)
}

export function admit(
  iface: Iface,
  instance: string,
  what: string,
  env: Env = process.env,
): Decision {
  return gate(loadPolicy(env), iface, instance, "observe", what)
}

export function macAccess(
  instance: string,
  path: string,
  op: Op,
  env: Env = process.env,
): MacDecision {
  return decideMac(loadPolicy(env), instance, path, op, env)
}

export function check(
  iface: Iface,
  instance: string,
  action: string,
  input: Readonly<Record<string, unknown>>,
  env: Env = process.env,
): Check {
  const loaded = loadPolicy(env)
  const d = decide(loaded, iface, instance, action)
  if (!d.allowed) return d
  const macPaths: Readonly<
    Record<string, { readonly key: string; readonly op: Op } | undefined>
  > = MAC_PATHS
  const want =
    iface === "mcp" && Object.hasOwn(macPaths, action)
      ? macPaths[action]
      : undefined
  if (want === undefined) return { ...d, mac: null }
  const path = input[want.key]
  if (typeof path !== "string")
    return { allowed: false, reason: `${action} needs ${want.key}, a Mac path` }
  const mac = decideMac(loaded, instance, path, want.op, env)
  return mac.allowed ? { ...d, mac } : mac
}

function layerJson(l: Layer): Record<string, unknown> {
  return {
    ...(l.mcp === undefined ? {} : { mcp: l.mcp }),
    ...(l.cua === undefined ? {} : { cua: l.cua }),
    ...(l.folders.length === 0 ? {} : { folders: l.folders }),
  }
}

export function policyJson(p: Policy): Record<string, unknown> | null {
  const winvm = layerJson(p.winvm)
  const instances = Object.fromEntries(
    Object.entries(p.instances)
      .map(([n, l]) => [n, layerJson(l)] as const)
      .filter(([, l]) => Object.keys(l).length > 0),
  )
  const out = {
    ...(Object.keys(winvm).length === 0 ? {} : { winvm }),
    ...(Object.keys(instances).length === 0 ? {} : { instances }),
  }
  return Object.keys(out).length === 0 ? null : out
}

export type Levels = Partial<Record<Iface, Level>>

export function withLevels(
  p: Policy,
  instance: string | null,
  changes: Levels,
): Policy {
  if (instance === null) return { ...p, winvm: { ...p.winvm, ...changes } }
  const layer = p.instances[instance] ?? { folders: [] }
  return {
    ...p,
    instances: { ...p.instances, [instance]: { ...layer, ...changes } },
  }
}

export type Widening =
  | {
      readonly kind: "level"
      readonly iface: Iface
      readonly scope: string | null
      readonly from: Level
      readonly to: Level
    }
  | {
      readonly kind: "folder"
      readonly scope: string | null
      readonly path: string
      readonly op: Op
    }

const layerIn = (p: Policy, scope: string | null): Layer | undefined =>
  scope === null ? p.winvm : p.instances[scope]

const grantsIn = (p: Policy, scope: string | null): readonly string[] =>
  (layerIn(p, scope)?.folders ?? []).flatMap((f) =>
    f.ops.map((op) => JSON.stringify([f.path, op])),
  )

export function widenings(before: Policy, after: Policy): readonly Widening[] {
  const scopes = [
    null,
    ...new Set([
      ...Object.keys(before.instances),
      ...Object.keys(after.instances),
    ]),
  ]
  return scopes.flatMap((scope): Widening[] => {
    const levels = IFACES.flatMap((iface): Widening[] => {
      const from = levelIn(before, iface, scope).level
      const to = levelIn(after, iface, scope).level
      const own = (p: Policy): Level | undefined => layerIn(p, scope)?.[iface]
      return own(before) !== own(after) && rank(to) > rank(from)
        ? [{ kind: "level", iface, scope, from, to }]
        : []
    })
    const had = new Set(grantsIn(before, scope))
    const folders = grantsIn(after, scope)
      .filter((g) => !had.has(g))
      .map((g): Widening => {
        const [path, op] = JSON.parse(g) as [string, Op]
        return { kind: "folder", scope, path, op }
      })
    return [...levels, ...folders]
  })
}

export function forgetAgents(instance: string, env: Env = process.env): void {
  const { policy, error } = loadPolicy(env)
  if (error !== null || policy.instances[instance] === undefined) return
  const instances = Object.fromEntries(
    Object.entries(policy.instances).filter(([n]) => n !== instance),
  )
  try {
    writeSection("agents", policyJson({ ...policy, instances }), env)
  } catch {}
}

const AGENTS_USAGE =
  "usage: winvm agents [-i name] [mcp=LEVEL] [cua=LEVEL] [--json] | winvm agents --policy | winvm agents --check=JSON"

export function agentsView(
  stored: Loaded,
  proposed: Policy,
  instances: readonly string[] = listInstances(),
): Record<string, unknown> {
  const vms = [
    ...new Set([...instances, ...Object.keys(proposed.instances)]),
  ].sort()
  return {
    levels: LEVELS,
    agents: policyJson(proposed),
    error: stored.error,
    widens: widenings(stored.policy, proposed),
    vms: vms.map((name) => ({ name, transfer: transferFolder(name) })),
  }
}

function printView(stored: Loaded, proposed: Policy): void {
  console.log(JSON.stringify(agentsView(stored, proposed)))
}

function checkCmd(proposed: string, env: Env): number {
  let raw: unknown
  try {
    raw = JSON.parse(proposed)
  } catch {
    console.error(`::error::--check takes the agents section as JSON`)
    return 2
  }
  const policy = parsePolicy(raw, env)
  if (typeof policy === "string") {
    console.error(`::error::${policy}`)
    return 1
  }
  printView(loadPolicy(env), policy)
  return 0
}

const SOURCE_NAME: Readonly<Record<Source, string>> = {
  "built-in": "built in",
  winvm: "set for every VM",
  instance: "set for this VM",
}

function parseChanges(words: readonly string[]): Levels | string {
  const changes: Partial<Record<Iface, Level>> = {}
  for (const w of words) {
    const eq = w.indexOf("=")
    const key = w.slice(0, eq)
    const value = w.slice(eq + 1)
    if (eq < 0 || !(IFACES as readonly string[]).includes(key))
      return `expected mcp=LEVEL or cua=LEVEL, got "${w}"`
    if (!isLevel(value))
      return `${key} is one of ${LEVELS.join(", ")}, got "${value}"`
    changes[key as Iface] = value
  }
  return changes
}

function show(
  loaded: Loaded,
  instance: string | null,
  json: boolean,
  env: Env,
): void {
  const levels = Object.fromEntries(
    IFACES.map((i) => [i, levelIn(loaded.policy, i, instance)]),
  ) as Record<Iface, ReturnType<typeof levelIn>>
  const folders: readonly (Folder & { readonly from?: Source })[] =
    instance === null
      ? loaded.policy.winvm.folders
      : rulesIn(loaded.policy, instance)
  if (json) {
    console.log(
      JSON.stringify({
        instance,
        ...levels,
        folders,
        error: loaded.error,
        settings: settingsPath(env),
      }),
    )
    return
  }
  if (loaded.error !== null) console.error(`::error::${loaded.error}`)
  console.log(instance === null ? "every VM:" : `${instance}:`)
  for (const i of IFACES)
    console.log(`  ${i}=${levels[i].level}  (${SOURCE_NAME[levels[i].from]})`)
  if (folders.length === 0) console.log("  no Mac folders")
  for (const f of folders)
    console.log(
      `  ${f.path}  ${f.ops.length === 0 ? "no access" : f.ops.join(", ")}${f.from === undefined ? "" : `  (${SOURCE_NAME[f.from]})`}`,
    )
}

export function agentsCmd(args: Args, env: Env = process.env): number {
  const proposed = args.flags.get("check")
  if (proposed !== undefined) return checkCmd(proposed, env)
  if (args.flags.has("policy")) {
    const loaded = loadPolicy(env)
    printView(loaded, loaded.policy)
    return 0
  }
  const instance = args.flags.get("instance") ?? null
  if (instance !== null && !isValidInstanceName(instance)) {
    console.error(`::error::"${instance}" isn't an instance name`)
    return 2
  }
  const changes = parseChanges(args.positional)
  if (typeof changes === "string") {
    console.error(`::error::${changes}\n${AGENTS_USAGE}`)
    return 2
  }
  const loaded = loadPolicy(env)
  if (Object.keys(changes).length > 0) {
    if (loaded.error !== null) {
      console.error(`::error::${loaded.error}`)
      return 1
    }
    const next = withLevels(loaded.policy, instance, changes)
    const wider = widenings(loaded.policy, next).map((w) =>
      w.kind === "level" ? `${w.iface}: ${w.from} → ${w.to}` : w.path,
    )
    if (wider.length > 0) {
      console.error(
        `::error::winvm agents only narrows access (${wider.join(", ")}). Allowing more is done by you in the winvm app, which confirms it's you.`,
      )
      return 1
    }
    writeSection("agents", policyJson(next), env)
  }
  show(loadPolicy(env), instance, args.flags.has("json"), env)
  return 0
}
