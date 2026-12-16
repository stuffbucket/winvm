import { randomUUID } from "node:crypto"
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { resolve } from "node:path"

import type { MacOSProtected, Op } from "./agentpolicy"
import { home } from "./paths"
import { readSettings } from "./settings"

type NoticeKind = "agentAccess" | "updates"

export interface Notice {
  readonly kind: NoticeKind
  readonly title: string
  readonly body: string
  readonly target: string
}

const OUTCOMES = [
  "shown",
  "quiet",
  "denied",
  "not-asked",
  "asking",
  "off",
  "unavailable",
  "failed",
  "no-app",
  "no-answer",
] as const
export type Outcome = (typeof OUTCOMES)[number]

export interface Sent {
  readonly outcome: Outcome
  readonly reason: string | null
}

type Env = Readonly<Record<string, string | undefined>>

export interface Channel {
  readonly dir: string
  readonly env: Env
  readonly answerMs: number
  alive(pid: number): boolean
  sleep(ms: number): Promise<void>
}

const POLL_MS = 50
const ANSWER_MS = 5000

const noticesDir = (): string => resolve(home(), "notices")

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const realChannel = (): Channel => ({
  dir: noticesDir(),
  env: process.env,
  answerMs: ANSWER_MS,
  alive: processAlive,
  sleep: async (ms) => {
    await Bun.sleep(ms)
  },
})

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

function appPid(dir: string): number | null {
  const app = readJson(resolve(dir, "app.json"))
  return isRecord(app) && Number.isSafeInteger(app.pid) && Number(app.pid) > 0
    ? Number(app.pid)
    : null
}

function answer(raw: unknown): Sent {
  if (
    isRecord(raw) &&
    (OUTCOMES as readonly unknown[]).includes(raw.outcome) &&
    (raw.reason === undefined ||
      raw.reason === null ||
      typeof raw.reason === "string")
  )
    return { outcome: raw.outcome as Outcome, reason: raw.reason ?? null }
  return { outcome: "failed", reason: "the winvm app's answer wasn't readable" }
}

export async function sendNotice(
  notice: Notice,
  c: Channel = realChannel(),
): Promise<Sent> {
  if (!readSettings(c.env)[`notifications.${notice.kind}`])
    return { outcome: "off", reason: null }
  const pid = appPid(c.dir)
  if (pid === null || !c.alive(pid)) return { outcome: "no-app", reason: null }
  const id = `${String(Date.now())}-${randomUUID()}`
  const queue = resolve(c.dir, "queue")
  const queued = resolve(queue, `${id}.json`)
  const result = resolve(c.dir, "results", `${id}.json`)
  mkdirSync(queue, { recursive: true })
  const tmp = resolve(queue, `${id}.tmp`)
  writeFileSync(tmp, JSON.stringify(notice))
  renameSync(tmp, queued)
  for (let waited = 0; waited < c.answerMs; waited += POLL_MS) {
    await c.sleep(POLL_MS)
    const raw = readJson(result)
    if (raw !== null) {
      rmSync(result, { force: true })
      return answer(raw)
    }
  }
  rmSync(queued, { force: true })
  return { outcome: "no-answer", reason: null }
}

const FOLDER_NAMES: Readonly<Record<MacOSProtected, string>> = {
  "~/Desktop": "Desktop folder",
  "~/Documents": "Documents folder",
  "~/Downloads": "Downloads folder",
  "~/Library/Mobile Documents/com~apple~CloudDocs": "iCloud Drive",
  "/Volumes": "external and network drives",
}

function names(folders: readonly MacOSProtected[]): string {
  const all = folders.map((f) => FOLDER_NAMES[f])
  return all.length <= 1
    ? (all[0] ?? "")
    : `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`
}

export interface AgentAccess {
  readonly instance: string
  readonly tool: string
  readonly path: string
  readonly op: Op
  readonly folders: readonly MacOSProtected[]
}

export function agentAccessNotice(a: AgentAccess): Notice {
  const verb = a.op === "read" ? "read" : "write to"
  return {
    kind: "agentAccess",
    title: `AI agent on “${a.instance}”: ${names(a.folders)}`,
    body: `Its ${a.tool} tool wants to ${verb} ${a.path}. If macOS now asks whether “winvm” can access your ${names(a.folders)}, it’s for this.`,
    target: "settings/agents",
  }
}

const SETTINGS = "System Settings → Notifications → winvm"

const FIX: Readonly<Record<Exclude<Outcome, "shown">, string>> = {
  off: "Agent access requests are turned off in winvm → Settings → Notifications. Ask the user to turn them on, then try again.",
  "no-app":
    "The winvm app isn't running to show it. Ask the user to open winvm, then try again.",
  "no-answer":
    "The winvm app didn't answer. Ask the user to check that winvm is open and responding, then try again.",
  unavailable:
    "This copy of winvm can't show notifications; they need the installed, signed winvm app.",
  denied: `winvm's notifications are turned off in macOS. Ask the user to allow them in ${SETTINGS} (winvm → Settings → Notifications has a button for it), then try again.`,
  quiet: `winvm's notifications arrive without a banner, so the user wouldn't see it. Ask the user to choose Banners or Alerts for winvm in ${SETTINGS}, then try again.`,
  asking:
    "macOS hadn't been asked to allow winvm's notifications, so winvm is asking the user now. Once they choose Allow, try again.",
  "not-asked":
    "winvm's notifications aren't allowed yet. Ask the user to choose Allow Notifications in winvm → Settings → Notifications, then try again.",
  failed: `macOS didn't show it. Try again; if it keeps failing, ask the user to check ${SETTINGS}.`,
}

export function unseen(a: AgentAccess, sent: Sent): string | null {
  if (sent.outcome === "shown") return null
  const detail = sent.reason === null ? "" : ` (${sent.reason})`
  return `macOS protects the user's ${names(a.folders)}, so before an AI agent opens ${a.path} winvm shows a notification saying which VM and tool are asking, and it couldn't be shown${detail}. ${FIX[sent.outcome]} Don't try to work around it.`
}
