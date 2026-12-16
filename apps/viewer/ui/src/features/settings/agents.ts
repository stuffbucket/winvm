import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import {
  agentsApply,
  cliError,
  errorMessage,
  outputText,
  winvm,
} from "../../backend"
import {
  failure,
  type Problem,
  SaveFailure,
} from "../../components/settings/save"
import { t } from "../../i18n"

export const IFACES = ["mcp", "cua"] as const
export type Iface = (typeof IFACES)[number]
export const OPS = ["read", "write"] as const
export type Op = (typeof OPS)[number]

const FolderSchema = z.strictObject({
  path: z.string(),
  ops: z.array(z.enum(OPS)),
})
const LayerSchema = z.strictObject({
  mcp: z.string().optional(),
  cua: z.string().optional(),
  folders: z.array(FolderSchema).default([]),
})
const PolicySchema = z.strictObject({
  winvm: LayerSchema.default({ folders: [] }),
  instances: z.record(z.string(), LayerSchema).default({}),
})
const WideningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("level"),
    iface: z.enum(IFACES),
    scope: z.string().nullable(),
    from: z.string(),
    to: z.string(),
  }),
  z.object({
    kind: z.literal("folder"),
    scope: z.string().nullable(),
    path: z.string(),
    op: z.enum(OPS),
  }),
])
const ViewSchema = z.object({
  levels: z.array(z.string()).min(1),
  agents: z.unknown(),
  error: z.string().nullable(),
  widens: z.array(WideningSchema),
  vms: z.array(z.object({ name: z.string(), transfer: z.string() })),
})

export type Folder = z.infer<typeof FolderSchema>
export type Layer = z.infer<typeof LayerSchema>
export type AgentPolicy = z.infer<typeof PolicySchema>
export type Widening = z.infer<typeof WideningSchema>
export type Scope = string | null

export interface AgentsView {
  readonly levels: readonly string[]
  readonly policy: AgentPolicy
  readonly written: unknown
  readonly error: string | null
  readonly widens: readonly Widening[]
  readonly vms: readonly { readonly name: string; readonly transfer: string }[]
}

const EMPTY: AgentPolicy = { winvm: { folders: [] }, instances: {} }

export function parseView(stdout: string): AgentsView | null {
  try {
    const v = ViewSchema.safeParse(JSON.parse(stdout)).data
    if (v === undefined) return null
    const policy =
      v.agents === null ? EMPTY : PolicySchema.safeParse(v.agents).data
    return policy === undefined
      ? null
      : {
          levels: v.levels,
          policy,
          written: v.agents,
          error: v.error,
          widens: v.widens,
          vms: v.vms,
        }
  } catch {
    return null
  }
}

const layerOf = (p: AgentPolicy, scope: Scope): Layer | undefined =>
  scope === null ? p.winvm : p.instances[scope]

export const ownLevel = (
  p: AgentPolicy,
  iface: Iface,
  scope: Scope,
): string | undefined => layerOf(p, scope)?.[iface]

export const levelOf = (
  v: AgentsView,
  p: AgentPolicy,
  iface: Iface,
  scope: Scope,
): string =>
  (scope === null ? undefined : p.instances[scope]?.[iface]) ??
  p.winvm[iface] ??
  v.levels[0] ??
  ""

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
  level: string | undefined,
): AgentPolicy =>
  withLayer(p, scope, (l) => {
    const { [iface]: _, ...rest } = l
    return level === undefined ? rest : { ...rest, [iface]: level }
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

export const setOps = (
  p: AgentPolicy,
  scope: Scope,
  path: string,
  ops: readonly Op[],
): AgentPolicy =>
  withLayer(p, scope, (l) => ({
    ...l,
    folders: l.folders.map((f) =>
      f.path === path ? { path, ops: OPS.filter((o) => ops.includes(o)) } : f,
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

export function folderRefusal(error: string, path: string): string {
  const why = error.replace(/^agents\.winvm\.folders\[\d+\]\.path /, "")
  return why.startsWith(`${path}: `) ? why.slice(path.length + 2) : why
}

const RefusalSchema = z.object({
  kind: z.enum(["cancelled", "unconfirmed", "refused"]),
  message: z.string(),
})

function refusalProblem(e: unknown): Problem {
  if (e instanceof SaveFailure) return e.problem
  const r = RefusalSchema.safeParse(e).data
  if (r?.kind === "cancelled")
    return { tone: "notice", message: t("agents.cancelled"), detail: null }
  if (r?.kind === "unconfirmed")
    return {
      tone: "error",
      message: t("agents.unconfirmed"),
      detail: r.message,
    }
  return {
    tone: "error",
    message: t("agents.failed"),
    detail: r?.message ?? (errorMessage(e) || null),
  }
}

export interface Agents {
  readonly view: AgentsView | null
  readonly problem: Problem | null
  readonly pending: AgentPolicy | null
  readonly reload: () => void
  readonly apply: (
    next: AgentPolicy,
    describe: (ws: readonly Widening[]) => string,
    confirming: () => void,
    refused?: (why: string) => string,
  ) => Promise<void>
  readonly reset: () => Promise<void>
}

export function useAgents(): Agents {
  const [view, setView] = useState<AgentsView | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [pending, setPending] = useState<AgentPolicy | null>(null)
  const [reads, setReads] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads is the count reload raises to read agent access again
  useEffect(() => {
    let gone = false
    setProblem(null)
    const failed = (detail: string): void => {
      if (!gone)
        setProblem({
          tone: "error",
          message: t("agents.readFailed"),
          detail: detail || null,
        })
    }
    winvm("agents", "--policy").then(
      (out) => {
        if (gone) return
        const got = out.code === 0 ? parseView(out.stdout) : null
        if (got === null) failed(cliError(out))
        else setView(got)
      },
      (e: unknown) => {
        failed(errorMessage(e))
      },
    )
    return () => {
      gone = true
    }
  }, [reads])
  const reload = useCallback(() => {
    setReads((n) => n + 1)
  }, [])
  const apply = useCallback(
    async (
      next: AgentPolicy,
      describe: (ws: readonly Widening[]) => string,
      confirming: () => void,
      refused: (why: string) => string = () => t("agents.failed"),
    ): Promise<void> => {
      setPending(next)
      try {
        const out = await winvm("agents", `--check=${JSON.stringify(next)}`)
        if (out.code !== 0) throw failure(refused(cliError(out)), cliError(out))
        const checked = parseView(out.stdout)
        if (checked === null) throw failure(t("agents.failed"), outputText(out))
        const reason =
          checked.widens.length === 0 ? null : describe(checked.widens)
        if (reason !== null) confirming()
        try {
          await agentsApply(checked.written, reason)
        } catch (e: unknown) {
          throw new SaveFailure(refusalProblem(e))
        }
        if (alive.current) setView({ ...checked, error: null, widens: [] })
      } finally {
        if (alive.current) setPending(null)
      }
    },
    [],
  )
  const reset = useCallback(async (): Promise<void> => {
    await agentsApply(null, null)
    if (alive.current) setReads((n) => n + 1)
  }, [])
  return { view, problem, pending, reload, apply, reset }
}
