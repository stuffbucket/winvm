export type WindowsMediaState =
  | { readonly kind: "idle" }
  | { readonly kind: "ready"; readonly path: string }

export type WindowsDownloadProgress =
  | { readonly kind: "contacting" }
  | {
      readonly kind: "downloading"
      readonly received: number
      readonly total: number | null
    }
  | { readonly kind: "checking" }

export type WindowsBuildProgress =
  | { readonly kind: "checking" }
  | { readonly kind: "preparing" }
  | { readonly kind: "creatingDisk" }
  | { readonly kind: "installing" }
  | { readonly kind: "finishing" }

export type MediaSelection = {
  readonly path: string
  readonly source: "managed" | "external"
}

export type WindowsDownloadFailureReason =
  | "microsoft"
  | "linkTimeout"
  | "network"
  | "invalid"
  | "busy"
  | "unknown"

export const downloadFailureReason = ({
  detail,
  message,
}: {
  readonly detail: string | null
  readonly message: string
}): WindowsDownloadFailureReason => {
  if (detail === "microsoft-link-timeout") return "linkTimeout"
  if (detail === "microsoft-page") return "microsoft"
  if (detail === "download-stalled") return "network"
  const lower = message.toLowerCase()
  if (lower.includes("another windows download")) return "busy"
  if (lower.includes("did not produce a link in time")) return "linkTimeout"
  if (
    lower.includes("did not issue") ||
    lower.includes("did not offer") ||
    lower.includes("microsoft request failed")
  )
    return "microsoft"
  if (
    lower.includes("stopped") ||
    lower.includes("could not start") ||
    lower.includes("http")
  )
    return "network"
  if (
    lower.includes("installer") ||
    lower.includes("arm64") ||
    lower.includes("iso")
  )
    return "invalid"
  return "unknown"
}

export type WindowsSetupState =
  | { readonly kind: "welcome"; readonly notice: "cancelled" | null }
  | { readonly kind: "acquiring"; readonly step: "contacting" | "checking" }
  | {
      readonly kind: "acquiring"
      readonly step: "downloading"
      readonly received: number
      readonly total: number | null
    }
  | { readonly kind: "ready"; readonly selection: MediaSelection }
  | {
      readonly kind: "building"
      readonly selection: MediaSelection
      readonly stage: WindowsBuildProgress["kind"]
    }
  | {
      readonly kind: "starting"
      readonly step: "machine"
      readonly desktopReady: boolean
    }
  | { readonly kind: "starting"; readonly step: "display" }
  | {
      readonly kind: "failed"
      readonly at: "download"
      readonly reason: WindowsDownloadFailureReason
    }
  | {
      readonly kind: "failed"
      readonly at: "build"
      readonly selection: MediaSelection
    }
  | { readonly kind: "failed"; readonly at: "start" | "display" }

export type WindowsSetupEvent =
  | { readonly kind: "nativeMediaChanged"; readonly state: WindowsMediaState }
  | { readonly kind: "selectedExternal"; readonly path: string }
  | { readonly kind: "downloadStarted" }
  | {
      readonly kind: "downloadProgressed"
      readonly progress: WindowsDownloadProgress
    }
  | { readonly kind: "downloadSucceeded"; readonly path: string }
  | {
      readonly kind: "downloadFailed"
      readonly reason: WindowsDownloadFailureReason
    }
  | { readonly kind: "buildStarted" }
  | {
      readonly kind: "buildProgressed"
      readonly progress: WindowsBuildProgress
    }
  | { readonly kind: "buildSucceeded" }
  | { readonly kind: "buildFailed" }
  | { readonly kind: "startSucceeded" }
  | { readonly kind: "startFailed" }
  | { readonly kind: "startRetry" }
  | { readonly kind: "desktopReady" }
  | { readonly kind: "displayTimedOut" }
  | { readonly kind: "displayRetry" }

export const initialWindowsSetupState: WindowsSetupState = {
  kind: "welcome",
  notice: null,
}

export const windowsSetupHoldsScreen = (state: WindowsSetupState): boolean =>
  state.kind === "building" ||
  state.kind === "starting" ||
  (state.kind === "failed" && (state.at === "start" || state.at === "display"))

const BUILD_ORDER: readonly WindowsBuildProgress["kind"][] = [
  "checking",
  "preparing",
  "creatingDisk",
  "installing",
  "finishing",
]

export function windowsSetupReducer(
  state: WindowsSetupState,
  event: WindowsSetupEvent,
): WindowsSetupState {
  switch (event.kind) {
    case "nativeMediaChanged":
      if (state.kind !== "welcome") return state
      return event.state.kind === "ready"
        ? {
            kind: "ready",
            selection: { path: event.state.path, source: "managed" },
          }
        : initialWindowsSetupState
    case "selectedExternal":
      return {
        kind: "ready",
        selection: { path: event.path, source: "external" },
      }
    case "downloadStarted":
      return state.kind === "building" || state.kind === "starting"
        ? state
        : { kind: "acquiring", step: "contacting" }
    case "downloadProgressed":
      if (state.kind === "building" || state.kind === "starting") return state
      return event.progress.kind === "downloading"
        ? {
            kind: "acquiring",
            step: "downloading",
            received: event.progress.received,
            total: event.progress.total,
          }
        : { kind: "acquiring", step: event.progress.kind }
    case "downloadSucceeded":
      return state.kind === "building" || state.kind === "starting"
        ? state
        : {
            kind: "ready",
            selection: { path: event.path, source: "managed" },
          }
    case "downloadFailed":
      return state.kind === "building" || state.kind === "starting"
        ? state
        : { kind: "failed", at: "download", reason: event.reason }
    case "buildStarted": {
      const selection =
        state.kind === "ready"
          ? state.selection
          : state.kind === "failed" && state.at === "build"
            ? state.selection
            : null
      return selection === null
        ? state
        : { kind: "building", selection, stage: "checking" }
    }
    case "buildProgressed": {
      if (state.kind !== "building") return state
      const current = BUILD_ORDER.indexOf(state.stage)
      const next = BUILD_ORDER.indexOf(event.progress.kind)
      return next <= current ? state : { ...state, stage: event.progress.kind }
    }
    case "buildSucceeded":
      return state.kind === "building"
        ? { kind: "starting", step: "machine", desktopReady: false }
        : state
    case "buildFailed":
      return state.kind === "building"
        ? { kind: "failed", at: "build", selection: state.selection }
        : state
    case "startSucceeded":
      return state.kind === "starting" && state.step === "machine"
        ? state.desktopReady
          ? initialWindowsSetupState
          : { kind: "starting", step: "display" }
        : state
    case "startFailed":
      return state.kind === "starting" && state.step === "machine"
        ? { kind: "failed", at: "start" }
        : state
    case "startRetry":
      return state.kind === "failed" && state.at === "start"
        ? { kind: "starting", step: "machine", desktopReady: false }
        : state
    case "desktopReady":
      if (state.kind === "starting")
        return state.step === "machine"
          ? { ...state, desktopReady: true }
          : initialWindowsSetupState
      return state.kind === "failed" && state.at === "display"
        ? initialWindowsSetupState
        : state
    case "displayTimedOut":
      return state.kind === "starting" && state.step === "display"
        ? { kind: "failed", at: "display" }
        : state
    case "displayRetry":
      return state.kind === "failed" && state.at === "display"
        ? { kind: "starting", step: "display" }
        : state
  }
}

export function parseWindowsDownloadProgress(
  value: unknown,
): WindowsDownloadProgress | null {
  if (typeof value !== "object" || value === null || !("kind" in value))
    return null
  if (value.kind === "contacting" || value.kind === "checking")
    return { kind: value.kind }
  if (
    value.kind === "downloading" &&
    "received" in value &&
    typeof value.received === "number" &&
    Number.isSafeInteger(value.received) &&
    value.received >= 0 &&
    "total" in value &&
    (value.total === null ||
      (typeof value.total === "number" &&
        Number.isSafeInteger(value.total) &&
        value.total > 0))
  )
    return { kind: value.kind, received: value.received, total: value.total }
  return null
}

export function parseWindowsBuildProgress(
  value: unknown,
): WindowsBuildProgress | null {
  if (typeof value !== "object" || value === null || !("kind" in value))
    return null
  switch (value.kind) {
    case "checking":
    case "preparing":
    case "creatingDisk":
    case "installing":
    case "finishing":
      return { kind: value.kind }
    default:
      return null
  }
}

export function parseWindowsMediaState(
  value: unknown,
): WindowsMediaState | null {
  if (typeof value !== "object" || value === null || !("kind" in value))
    return null
  if (value.kind === "idle") return { kind: value.kind }
  if (
    value.kind === "ready" &&
    "path" in value &&
    typeof value.path === "string"
  )
    return { kind: value.kind, path: value.path }
  return null
}
