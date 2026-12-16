import { z } from "zod"

export const LEVELS = ["off", "observe", "interact", "full"] as const
export type Level = (typeof LEVELS)[number]
export const IFACES = ["mcp", "cua"] as const
export type Iface = (typeof IFACES)[number]
export type Op = "read" | "write"

const LevelSchema = z.enum(LEVELS)
const FolderSchema = z.strictObject({
  path: z.string(),
  ops: z.array(z.enum(["read", "write"])),
})
const LayerSchema = z.strictObject({
  mcp: LevelSchema.optional(),
  cua: LevelSchema.optional(),
  folders: z.array(FolderSchema).default([]),
})
const PolicySchema = z.strictObject({
  winvm: LayerSchema.default({ folders: [] }),
  instances: z.record(z.string(), LayerSchema).default({}),
})

export type Folder = z.infer<typeof FolderSchema>
export type Layer = z.infer<typeof LayerSchema>
export type AgentPolicy = z.infer<typeof PolicySchema>
export type Scope = string | null

export const EMPTY: AgentPolicy = { winvm: { folders: [] }, instances: {} }

export const transferFolder = (instance: string): string =>
  `~/winvm-transfer/${instance}`

export function parseAgents(stdout: string): AgentPolicy | null {
  try {
    const raw: unknown = JSON.parse(stdout)
    return raw === null ? EMPTY : (PolicySchema.safeParse(raw).data ?? null)
  } catch {
    return null
  }
}

function layerJson(l: Layer): Record<string, unknown> {
  return {
    ...(l.mcp === undefined ? {} : { mcp: l.mcp }),
    ...(l.cua === undefined ? {} : { cua: l.cua }),
    ...(l.folders.length === 0 ? {} : { folders: l.folders }),
  }
}

export function agentsJson(p: AgentPolicy): Record<string, unknown> | null {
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

const rank = (l: Level): number => LEVELS.indexOf(l)

const layerOf = (p: AgentPolicy, scope: Scope): Layer | undefined =>
  scope === null ? p.winvm : p.instances[scope]

export function levelOf(p: AgentPolicy, iface: Iface, scope: Scope): Level {
  return (
    (scope === null ? undefined : p.instances[scope]?.[iface]) ??
    p.winvm[iface] ??
    "off"
  )
}

export const ownLevel = (
  p: AgentPolicy,
  iface: Iface,
  scope: Scope,
): Level | undefined => layerOf(p, scope)?.[iface]

function withLayer(
  p: AgentPolicy,
  scope: Scope,
  change: (l: Layer) => Layer,
): AgentPolicy {
  if (scope === null) return { ...p, winvm: change(p.winvm) }
  const layer = p.instances[scope] ?? { folders: [] }
  return { ...p, instances: { ...p.instances, [scope]: change(layer) } }
}

export const setLevel = (
  p: AgentPolicy,
  scope: Scope,
  iface: Iface,
  level: Level | undefined,
): AgentPolicy =>
  withLayer(p, scope, (l) => {
    const { [iface]: _, ...rest } = l
    const keep = level === undefined || (scope === null && level === "off")
    return keep ? rest : { ...rest, [iface]: level }
  })

export const addFolder = (
  p: AgentPolicy,
  scope: Scope,
  path: string,
): AgentPolicy =>
  withLayer(p, scope, (l) =>
    l.folders.some((f) => f.path === path)
      ? l
      : { ...l, folders: [...l.folders, { path, ops: ["read"] }] },
  )

export const setOp = (
  p: AgentPolicy,
  scope: Scope,
  path: string,
  op: Op,
  on: boolean,
): AgentPolicy =>
  withLayer(p, scope, (l) => ({
    ...l,
    folders: l.folders.map((f) =>
      f.path !== path
        ? f
        : {
            path,
            ops: (["read", "write"] as const).filter((o) =>
              o === op ? on : f.ops.includes(o),
            ),
          },
    ),
  }))

export const removeFolder = (
  p: AgentPolicy,
  scope: Scope,
  path: string,
): AgentPolicy =>
  withLayer(p, scope, (l) => ({
    ...l,
    folders: l.folders.filter((f) => f.path !== path),
  }))

export type Widening =
  | {
      readonly kind: "level"
      readonly iface: Iface
      readonly scope: Scope
      readonly to: Level
    }
  | {
      readonly kind: "folder"
      readonly scope: Scope
      readonly path: string
      readonly op: Op
    }

const scopesOf = (a: AgentPolicy, b: AgentPolicy): Scope[] => [
  null,
  ...new Set([...Object.keys(a.instances), ...Object.keys(b.instances)]),
]

const grants = (p: AgentPolicy, scope: Scope): string[] =>
  (layerOf(p, scope)?.folders ?? []).flatMap((f) =>
    f.ops.map((op) => JSON.stringify([f.path, op])),
  )

export function widenings(
  before: AgentPolicy,
  after: AgentPolicy,
): readonly Widening[] {
  return scopesOf(before, after).flatMap((scope): Widening[] => {
    const levels = IFACES.flatMap((iface): Widening[] =>
      ownLevel(before, iface, scope) !== ownLevel(after, iface, scope) &&
      rank(levelOf(after, iface, scope)) > rank(levelOf(before, iface, scope))
        ? [{ kind: "level", iface, scope, to: levelOf(after, iface, scope) }]
        : [],
    )
    const had = new Set(grants(before, scope))
    const folders = grants(after, scope)
      .filter((g) => !had.has(g))
      .map((g): Widening => {
        const [path, op] = JSON.parse(g) as [string, Op]
        return { kind: "folder", scope, path, op }
      })
    return [...levels, ...folders]
  })
}

export function folderRefusal(error: string, path: string): string {
  const why = error.replace(/^agents\.winvm\.folders\[\d+\]\.path /, "")
  return why.startsWith(`${path}: `) ? why.slice(path.length + 2) : why
}
