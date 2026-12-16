import { z } from "zod"

export const PERMISSION_STATES = [
  "allowed",
  "denied",
  "not-asked",
  "quiet",
  "unavailable",
  "unknown",
] as const
export type PermissionState = (typeof PERMISSION_STATES)[number]

const Status = z.object({
  state: z.enum(PERMISSION_STATES),
  reason: z.string().nullable(),
})
export type NotificationStatus = z.infer<typeof Status>

export const UNKNOWN_STATUS: NotificationStatus = {
  state: "unknown",
  reason: null,
}

export function parseStatus(raw: unknown): NotificationStatus {
  return Status.safeParse(raw).data ?? UNKNOWN_STATUS
}

export const NOTICE_KINDS = ["agentAccess", "updates"] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]
export type Kinds = Readonly<Record<NoticeKind, boolean>>

export const DEFAULT_KINDS: Kinds = { agentAccess: true, updates: true }

const settingKey = (kind: NoticeKind): string => `notifications.${kind}`

export function parseKinds(stdout: string): Kinds {
  let raw: unknown
  try {
    raw = JSON.parse(stdout)
  } catch {
    return DEFAULT_KINDS
  }
  const got = z.record(z.string(), z.unknown()).safeParse(raw).data ?? {}
  const value = (kind: NoticeKind): boolean => {
    const v = got[settingKey(kind)]
    return typeof v === "boolean" ? v : DEFAULT_KINDS[kind]
  }
  return { agentAccess: value("agentAccess"), updates: value("updates") }
}

export const kindArgs = (kind: NoticeKind, on: boolean): string[] => [
  "settings",
  `${settingKey(kind)}=${String(on)}`,
  "--json",
]

export type Remedy = "allow" | "openSettings" | null

export const remedyFor = (state: PermissionState): Remedy =>
  state === "not-asked"
    ? "allow"
    : state === "denied" || state === "quiet"
      ? "openSettings"
      : null

export type SettingsSection = "notifications" | "agents"

export function sectionOf(target: string | null): SettingsSection | null {
  if (target === "settings/notifications") return "notifications"
  if (target === "settings/agents") return "agents"
  return null
}
