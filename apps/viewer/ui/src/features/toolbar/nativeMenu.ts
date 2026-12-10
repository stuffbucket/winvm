import type { SystemKeys } from "../../backend"
import { controls, isLivePhase, type Phase } from "../../model"

export function nativeMenuState(p: {
  phase: Phase | null
  setup: boolean
  busy: boolean
  hostReady: boolean
  instance: boolean
  forwardInput: boolean
  keyboardCaptured: boolean
  resizable: boolean
  modal: boolean
  systemKeys: SystemKeys | null
}): Record<string, boolean> {
  const c = controls(
    p.phase ?? "missing",
    p.busy || p.phase === null || !p.hostReady,
  )
  const appAvailable = !p.modal
  const machineAvailable = appAvailable && !p.setup
  const has =
    machineAvailable && p.instance && p.phase !== null && p.phase !== "missing"
  const acceptsInput = !p.setup && p.instance && c.screen
  return {
    settings: appAvailable,
    "new-tab": machineAvailable && c.terminal,
    checkpoints: has,
    "rename-window": has,
    "vm-new": machineAvailable && !p.busy,
    "vm-choose": machineAvailable && !p.busy,
    "vm-delete": has && !p.busy,
    "vm-start": machineAvailable && c.start,
    "vm-stop": machineAvailable && c.shutDown,
    "vm-reboot": machineAvailable && c.restart,
    "vm-pause": machineAvailable && c.pause,
    "vm-resume": machineAvailable && c.resume,
    "vm-sleep": machineAvailable && c.sleep,
    "vm-lock": machineAvailable && c.lock,
    "vm-kill": machineAvailable && isLivePhase(p.phase) && !p.busy,
    "vm-save":
      machineAvailable &&
      !p.busy &&
      (p.phase === "running" || p.phase === "paused"),
    "vm-files": machineAvailable && c.terminal,
    "vm-files-menu": machineAvailable && c.terminal,
    "vm-shells": machineAvailable && c.terminal,
    "vm-share": has,
    "view-actual-size": machineAvailable && c.screen && !p.resizable,
    "view-screen-size": machineAvailable && c.screen && p.resizable,
    "view-screen-sharing": machineAvailable && c.screen,
    "view-details": machineAvailable,
    "view-pause-overlay": machineAvailable,
    "capture-keyboard":
      appAvailable && acceptsInput && p.forwardInput && !p.keyboardCaptured,
    "release-keyboard": acceptsInput && p.keyboardCaptured,
    "allow-system-keys":
      appAvailable && acceptsInput && p.systemKeys === "needsPermission",
    "send-windows-key": appAvailable && acceptsInput && p.forwardInput,
    "send-ctrl-alt-delete": appAvailable && acceptsInput && p.forwardInput,
  }
}
