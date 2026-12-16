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

export type Remedy = "allow" | "openSettings" | null

export const remedyFor = (state: PermissionState): Remedy =>
  state === "not-asked"
    ? "allow"
    : state === "denied" || state === "quiet"
      ? "openSettings"
      : null

export const SETTINGS_TABS = [
  "general",
  "notifications",
  "agents",
  "vm",
] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

export function tabOf(target: string | null): SettingsTab | null {
  if (target === "settings/notifications") return "notifications"
  if (target === "settings/agents") return "agents"
  return null
}
