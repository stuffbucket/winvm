import type { Size } from "@winvm/displayfit"
import type { CSSProperties, JSX } from "react"
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react"

import {
  type Action,
  agentFetch,
  announceTitle,
  buildWindowsImage,
  downloadWindowsMedia,
  errorMessage,
  GUEST_FOLDERS_IN_FINDER,
  type GuestShare,
  installedShells,
  isSidecarError,
  noteInput,
  onFileDrop,
  onMcpHttpStopped,
  onMenu,
  onNotificationOpen,
  openAccessibilitySettings,
  openFiles,
  openLink,
  openShareInFinder,
  openTerminal,
  outputText,
  pickWindowsIso,
  popupActions,
  popupMenu,
  revealInFinder,
  type SystemKeys,
  setDisplaySize,
  setMainMenuState,
  setWindowTitle,
  shareStart,
  shareStop,
  systemKeysStatus,
  takeNotificationTarget,
  trace,
  windowsMediaState,
  winvm,
} from "./backend"
import { ConfirmDialog } from "./components/ConfirmDialog"
import { cx } from "./components/cx"
import { Popover } from "./components/Popover"
import { HTTP_ACCEPTED, HTTP_OK } from "./constants"
import { pixelRatio } from "./dpr"
import { SharePanel } from "./features/actions/SharePanel"
import { CheckpointCanvas } from "./features/checkpoints/CheckpointCanvas"
import { ClosePolicyDialog } from "./features/close/ClosePolicyDialog"
import { useCloseFlow } from "./features/close/useCloseFlow"
import { useCopies } from "./features/files/useCopies"
import { useMachineInfo } from "./features/hardware/useMachineInfo"
import {
  DeleteMachineBody,
  type Deleting,
} from "./features/machines/DeleteMachine"
import {
  createArgs,
  destroyArgs,
  isLive as machineLive,
  nextAfterDelete,
  parseImages,
} from "./features/machines/machines"
import {
  type NewMachine,
  NewMachineDialog,
} from "./features/machines/NewMachineDialog"
import { MICROSOFT_WINDOWS_URL } from "./features/media/constants"
import {
  downloadFailureReason,
  initialWindowsSetupState,
  windowsSetupHoldsScreen,
  windowsSetupReducer,
} from "./features/media/state"
import { WindowsMediaSetup } from "./features/media/WindowsMediaSetup"
import { type Notice, Notices } from "./features/notices/Notices"
import { OperationOverlay } from "./features/operation/OperationOverlay"
import { Overview } from "./features/overview/Overview"
import { Panel } from "./features/panel/Panel"
import { ReferenceDialog } from "./features/reference/ReferenceDialog"
import { InputNotes } from "./features/screen/activity"
import { inputRule } from "./features/screen/input"
import { Screen, type ScreenHandle } from "./features/screen/Screen"
import {
  presetDisplaySize,
  screenPresetFromMenu,
} from "./features/screen/sizes"
import { type SettingsSection, sectionOf } from "./features/settings/notify"
import { SettingsDialog } from "./features/settings/SettingsDialog"
import {
  DEFAULT_SETTINGS,
  loadSettings,
  savePauseOverlay,
} from "./features/settings/settings"
import { useSharedFolder } from "./features/sharedfolder/useSharedFolder"
import {
  defaultShell,
  installedList,
  type Launch,
  runnable,
  shellCache,
  shellMenu,
} from "./features/terminal/shells"
import { nativeMenuState } from "./features/toolbar/nativeMenu"
import { type PanelId, Toolbar } from "./features/toolbar/Toolbar"
import type { UsageContext } from "./features/usage/Resources"
import { useUsage } from "./features/usage/useUsage"
import { inputPhase } from "./features/winvm/agentSeen"
import { pauseMenu } from "./features/winvm/pauseMenu"
import type { Verb } from "./features/winvm/useWinvm"
import { useWinvm } from "./features/winvm/useWinvm"
import { t } from "./i18n"
import type { ClosePolicy, Phase, Share } from "./model"
import {
  controls,
  displaySize,
  isFrozen,
  isLivePhase,
  parseShare,
  shareForInstance,
  shareMustStop,
  shownTitle,
  startSteps,
  terminalBlocked,
} from "./model"

type Confirm = { kind: "stop" | "reboot" | "kill" }

const DISPLAY_WAIT_MS = 2000
const DISPLAY_REQUEST_TIMEOUT_MS = 22_000
const FIRST_DESKTOP_FRAME_TIMEOUT_MS = 30_000

const NOTICE_DISMISS_MS = 8000

const CONFIRM_ACTION: Record<Confirm["kind"], string> = {
  stop: "action.shutDown",
  reboot: "action.restart",
  kill: "action.forceStop",
}

const PANEL_LABEL: Record<PanelId, string> = {
  files: "action.files",
  share: "action.share",
}

interface AppProps {
  readonly fixtureLabel?: string | null
}

export function App({ fixtureLabel = null }: AppProps = {}): JSX.Element {
  const w = useWinvm()
  const close = useCloseFlow(w)
  const closeFailed = close.state.kind === "failed" ? close.state : null
  const closeAsking =
    close.state.kind === "asking" || close.state.kind === "waiting"
  const sessionEnd = closeAsking ? null : close.session
  const [actualSize, setActualSize] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsFocus, setSettingsFocus] = useState<SettingsSection | null>(
    null,
  )
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [startedFrom, setStartedFrom] = useState<Phase | null>(null)
  const [open, setOpen] = useState<{ id: PanelId; anchor: HTMLElement } | null>(
    null,
  )
  const [share, setShare] = useState<Share | null>(null)
  const activeShare = shareForInstance(share, w.name)
  const [sharing, setSharing] = useState<{
    starting: boolean
    error: string | null
  }>({ starting: false, error: null })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [finding, setFinding] = useState<string | null>(null)
  const [reference, setReference] = useState<{ text: string | null } | null>(
    null,
  )
  const [firstRunImages, setFirstRunImages] = useState<string[] | null>(null)
  const [windowsSetup, dispatchWindowsSetup] = useReducer(
    windowsSetupReducer,
    initialWindowsSetupState,
  )
  const waitingForDesktop =
    windowsSetup.kind === "starting" && windowsSetup.step === "display"
  useEffect(() => {
    if (!waitingForDesktop) return
    const timeout = setTimeout(() => {
      dispatchWindowsSetup({ kind: "displayTimedOut" })
    }, FIRST_DESKTOP_FRAME_TIMEOUT_MS)
    return () => {
      clearTimeout(timeout)
    }
  }, [waitingForDesktop])
  const [dropping, setDropping] = useState(false)
  const [checkpoints, setCheckpoints] = useState(false)
  const [closeCheckpoints, setCloseCheckpoints] = useState(0)
  const checkpointOpener = useRef<Element | null>(null)
  useEffect(() => {
    if (checkpoints) return
    const opener = checkpointOpener.current
    checkpointOpener.current = null
    if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
  }, [checkpoints])
  const [keyboardCaptured, setKeyboardCaptured] = useState(false)
  const [systemKeys, noteSystemKeys] = useState<SystemKeys | null>(null)
  const [askSystemKeys, setAskSystemKeys] = useState<"capture" | "menu" | null>(
    null,
  )
  const systemKeysAsked = useRef(false)
  const [settingClosePolicy, setSettingClosePolicy] = useState(false)
  const [closePolicyError, setClosePolicyError] = useState<{
    name: string
    text: string
  } | null>(null)
  const screen = useRef<ScreenHandle | null>(null)
  const inputNotes = useMemo(() => {
    const name = w.name
    if (name === null) return null
    return new InputNotes(() => {
      noteInput(name).catch((error: unknown) => {
        trace(`noting input for ${name} failed: ${errorMessage(error)}`)
      })
    })
  }, [w.name])

  const loadFirstRunImages = useCallback(async (): Promise<string[]> => {
    try {
      const out = await winvm("list", "--json")
      if (out.code !== 0)
        throw new Error(outputText(out) || "winvm list did not return images")
      const found = parseImages(out.stdout)
      setFirstRunImages(found)
      return found
    } catch {
      setFirstRunImages(null)
      return []
    }
  }, [])

  useEffect(() => {
    void loadFirstRunImages()
    windowsMediaState()
      .then((state) => {
        dispatchWindowsSetup({ kind: "nativeMediaChanged", state })
      })
      .catch(() => {
        dispatchWindowsSetup({ kind: "downloadFailed", reason: "unknown" })
      })
  }, [loadFirstRunImages])
  useEffect(() => {
    const refresh = (): void => {
      systemKeysStatus()
        .then(noteSystemKeys)
        .catch((error: unknown) => {
          console.warn("reading the system-shortcut permission failed", error)
        })
    }
    refresh()
    window.addEventListener("focus", refresh)
    return () => {
      window.removeEventListener("focus", refresh)
    }
  }, [])
  const requestCapture = (): void => {
    if (systemKeys === "needsPermission" && !systemKeysAsked.current)
      setAskSystemKeys("capture")
    else setKeyboardCaptured(true)
  }
  const allowSystemKeys = (): void => {
    openAccessibilitySettings().catch((e: unknown) => {
      setNotice({
        tone: "error",
        title: t("systemKeys.openFailed"),
        detail: errorMessage(e),
      })
    })
  }

  const phase = w.phase
  const live = isLivePhase(phase)
  const frozen = isFrozen(phase)
  const held = phase === "paused" || phase === "asleep" ? phase : null
  const operating = w.operation !== null
  useEffect(() => {
    if (phase !== "missing" || w.names.length !== 0) return
    const refresh = (): void => {
      void loadFirstRunImages()
    }
    window.addEventListener("focus", refresh)
    return () => {
      window.removeEventListener("focus", refresh)
    }
  }, [phase, w.names.length, loadFirstRunImages])
  const protect = async (): Promise<void> => {
    const stowed = await w.act("stow")
    if (stowed?.code === 0) await w.act("start")
  }
  const input = inputRule(inputPhase(phase, w.agentSeen), operating)
  const [released, setReleased] = useState<string | null>(null)
  useEffect(() => {
    if (input.forward) setReleased(null)
    else if (keyboardCaptured) {
      setKeyboardCaptured(false)
      setReleased(input.released)
    }
  }, [input.forward, input.released, keyboardCaptured])
  const inputRef = useRef(input)
  inputRef.current = input
  useEffect(() => {
    trace(
      `input: ${input.forward ? "to the guest" : `held back (${input.why ?? "?"})`}; phase ${String(phase)}, verb ${String(w.busy)}`,
    )
  }, [input.forward, input.why, phase, w.busy])
  const installingWindows =
    windowsSetup.kind === "building" || windowsSetup.kind === "starting"
  const setupMode =
    windowsSetupHoldsScreen(windowsSetup) ||
    (phase === "missing" &&
      w.names.length === 0 &&
      firstRunImages !== null &&
      firstRunImages.length === 0)
  const protectedBusy = operating || installingWindows
  const guestReady = phase === "running" && !protectedBusy
  const hostReady = w.checks === null || w.checks.ready
  const c = controls(
    phase ?? "missing",
    protectedBusy || phase === null || !hostReady,
  )
  const blocked = terminalBlocked(
    phase ?? "missing",
    protectedBusy || phase === null || !hostReady,
  )
  const display = displaySize(w.status?.screen ?? null)
  const liveSource = useCallback(
    () => document.querySelector<HTMLCanvasElement>(".screen__canvas canvas"),
    [],
  )
  const showScreen = live && w.connection !== null
  const bridging = !showScreen && w.switching && w.busy === null
  const resizable = display.device === "virtio-gpu"
  const steps =
    w.busy === "start" && !showScreen
      ? startSteps(startedFrom === "missing", w.status)
      : null
  const activity =
    w.busy !== null
      ? t(`busy.${w.busy}`)
      : phase === "starting"
        ? t("state.starting")
        : held !== null
          ? t(`state.${held}`)
          : null

  const resizeGuest = useCallback(
    async (size: Size, scale: number): Promise<void> => {
      if (w.name === null) return
      if (!guestReady)
        throw new Error("Windows is not ready for a new size yet")
      const reply = await agentFetch(
        w.name,
        "POST",
        "/display",
        {
          op: "set",
          width: size.width,
          height: size.height,
          waitMs: DISPLAY_WAIT_MS,
          scale,
        },
        DISPLAY_REQUEST_TIMEOUT_MS,
      )
      if (reply.status !== HTTP_OK && reply.status !== HTTP_ACCEPTED)
        throw new Error(
          `the agent answered ${String(reply.status)}: ${JSON.stringify(reply.body)}`,
        )
    },
    [w.name, guestReady],
  )
  const metered = live ? (w.status?.pid ?? null) : null
  const usage = useUsage(
    metered,
    guestReady ? w.name : null,
    w.status?.cpus ?? null,
    w.status?.memoryMiB ?? null,
  )
  const usageContext: UsageContext = {
    cpus: w.status?.cpus ?? null,
    overlayBytes: w.status?.overlayBytes ?? null,
  }
  const sharedFolder = useSharedFolder(w.name, phase, guestReady, detailsOpen)
  const machineInfo = useMachineInfo(
    w.name,
    phase,
    guestReady,
    detailsOpen || settingsOpen,
  )

  const run = (verb: Verb, arg?: string): void => {
    if (verb === "start") setStartedFrom(phase)
    void w.act(verb, arg)
  }

  const [pauseOverlay, setPauseOverlay] = useState(
    DEFAULT_SETTINGS.pauseOverlay,
  )
  useEffect(() => {
    let gone = false
    void loadSettings(winvm).then((s) => {
      if (!gone) setPauseOverlay(s.pauseOverlay)
    })
    return () => {
      gone = true
    }
  }, [])
  const changePauseOverlay = (on: boolean): void => {
    setPauseOverlay(on)
    void savePauseOverlay(winvm, on).then((why) => {
      if (why !== null)
        setNotice({ tone: "error", title: t("settings.failed"), detail: why })
    })
  }
  const openPauseMenu = (): void => {
    popupActions(
      pauseMenu({
        t,
        overlay: pauseOverlay,
        controls: c,
        setOverlay: changePauseOverlay,
        sleep: () => {
          run("sleep")
        },
        lock: () => {
          run("lock")
        },
      }),
    ).catch(() => undefined)
  }
  const wake = (): void => {
    if (!operating && phase === "asleep") run("wake")
  }

  const copies = useCopies(w.name)
  const copyIn = copies.copyIn

  useEffect(
    () =>
      onFileDrop(
        (paths) => {
          if (checkpoints) return
          if (guestReady) copyIn(paths, null)
          else if (paths.length > 0)
            setNotice({ tone: "error", title: t("files.notRunning") })
        },
        (over) => {
          setDropping(over && guestReady && !checkpoints)
        },
      ),
    [guestReady, copyIn, checkpoints],
  )

  const titles = w.titles
  const title = w.name === null ? null : shownTitle(w.name, titles[w.name])
  const [renaming, setRenaming] = useState(false)
  useEffect(() => {
    setWindowTitle(title ?? t("app.name"))
  }, [title])
  useEffect(() => {
    for (const [instance, set] of Object.entries(titles))
      announceTitle({ instance, title: set })
  }, [titles])
  const rename = w.rename
  const renamed = (next: string | null): void => {
    setRenaming(false)
    if (next === null || title === null || next.trim() === title) return
    rename(next)
      .then((why) => {
        if (why !== null)
          setNotice({ tone: "error", title: t("rename.failed"), detail: why })
      })
      .catch((e: unknown) => {
        setNotice({
          tone: "error",
          title: t("rename.failed"),
          detail: errorMessage(e),
        })
      })
  }

  const [newOpen, setNewOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [images, setImages] = useState<string[] | null>(null)
  const [startNext, setStartNext] = useState<string | null>(null)
  const openNew = (): void => {
    setCreateError(null)
    setImages(null)
    setNewOpen(true)
    winvm("list", "--json")
      .then((out) => {
        setImages(parseImages(out.stdout))
      })
      .catch(() => {
        setImages([])
      })
  }
  const createMachine = (m: NewMachine): void => {
    setCreating(true)
    setCreateError(null)
    winvm(...createArgs(m.name, m.image))
      .then(async (out) => {
        if (out.code !== 0) {
          setCreateError(outputText(out) || t("machine.createFailed"))
          return
        }
        await w.refresh()
        w.select(m.name)
        if (m.start) setStartNext(m.name)
        setNewOpen(false)
      })
      .catch((e: unknown) => {
        setCreateError(errorMessage(e))
      })
      .finally(() => {
        setCreating(false)
      })
  }
  useEffect(() => {
    if (
      startNext !== null &&
      w.name === startNext &&
      phase === "stopped" &&
      !operating
    ) {
      setStartNext(null)
      setStartedFrom("missing")
      void w.act("start")
    }
  }, [startNext, w.name, phase, operating, w.act])

  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const [keepSaves, setKeepSaves] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const deleteMachine = async (d: Deleting): Promise<void> => {
    setDeleteBusy(true)
    try {
      if (d.live) await winvm("kill", "-i", d.name)
      const out = await winvm(...destroyArgs(d.name, keepSaves))
      if (out.code !== 0) {
        setNotice({
          tone: "error",
          title: t("machine.deleteFailed", { title: d.title }),
          detail: outputText(out),
        })
        return
      }
      const next = nextAfterDelete(w.names, d.name)
      await w.refresh()
      w.select(next ?? "default")
      setNotice({
        tone: "notice",
        title: t(keepSaves ? "machine.deletedKept" : "machine.deleted", {
          title: d.title,
        }),
      })
    } catch (e) {
      setNotice({
        tone: "error",
        title: t("machine.deleteFailed", { title: d.title }),
        detail: errorMessage(e),
      })
    } finally {
      setDeleteBusy(false)
      setDeleting(null)
    }
  }

  const shells = useMemo(() => shellCache(installedShells), [])
  useEffect(() => {
    if (w.name === null) return
    if (guestReady) void shells.get(w.name)
    else shells.forget(w.name)
  }, [shells, w.name, guestReady])

  const terminal = useCallback(
    (launch: Launch | null): void => {
      const instance = w.name
      if (instance === null || !c.terminal) return
      shells
        .get(instance)
        .then((installed) =>
          openTerminal({
            instance,
            ...runnable(
              launch ?? { shell: defaultShell(installed), cwd: null },
              installed,
            ),
            installed: installedList(installed),
            title: titles[instance] ?? null,
          }),
        )
        .catch((e: unknown) => {
          setNotice({
            tone: "error",
            title: t("terminal.failed"),
            detail: errorMessage(e),
          })
        })
    },
    [shells, w.name, c.terminal, titles],
  )

  const terminalMenu = (): void => {
    const instance = w.name
    if (instance === null) return
    shells
      .get(instance)
      .then((installed) =>
        popupMenu(shellMenu(t, installed), (item) => {
          terminal(item.launch)
        }),
      )
      .catch((e: unknown) => {
        setNotice({
          tone: "error",
          title: t("terminal.failed"),
          detail: errorMessage(e),
        })
      })
  }

  const canCheckpoints =
    w.name !== null && phase !== null && phase !== "missing"
  const openCheckpoints = useCallback(() => {
    setOpen(null)
    if (canCheckpoints && !checkpoints && !settingsOpen) {
      checkpointOpener.current = document.activeElement
      setKeyboardCaptured(false)
      setDropping(false)
      setCheckpoints(true)
    }
  }, [canCheckpoints, checkpoints, settingsOpen])
  const toggleCheckpoints = useCallback(() => {
    if (checkpoints) setCloseCheckpoints((n) => n + 1)
    else openCheckpoints()
  }, [checkpoints, openCheckpoints])
  const canSave = (phase === "running" || phase === "paused") && !operating
  const checkpointsMenu = (): void => {
    popupActions([
      {
        kind: "action",
        label: t("checkpoints.saveNow"),
        enabled: canSave,
        run: () => {
          run("save")
        },
      },
      { kind: "separator" },
      {
        kind: "action",
        label: t("checkpoints.showAll"),
        accelerator: "CmdOrCtrl+Shift+T",
        run: openCheckpoints,
      },
    ]).catch((e: unknown) => {
      setNotice({
        tone: "error",
        title: t("checkpoints.menuFailed"),
        detail: errorMessage(e),
      })
    })
  }

  const menuEnabled = nativeMenuState({
    phase,
    setup: setupMode,
    busy: operating,
    hostReady,
    instance: w.name !== null,
    forwardInput: input.forward,
    keyboardCaptured,
    resizable,
    modal:
      checkpoints ||
      settingsOpen ||
      closeAsking ||
      confirm !== null ||
      deleting !== null ||
      newOpen ||
      reference !== null ||
      askSystemKeys !== null,
    systemKeys,
  })
  const menuStateKey = JSON.stringify(menuEnabled)
  useEffect(() => {
    setMainMenuState(JSON.parse(menuStateKey) as Record<string, boolean>).catch(
      (e: unknown) => {
        console.warn("updating native menu failed", e)
      },
    )
  }, [menuStateKey])
  const install = w.installCommand
  const menuHandler = useRef<(id: string) => void>(() => undefined)
  menuHandler.current = (id) => {
    if (menuEnabled[id] === false) return
    if (id === "vm-new") openNew()
    if (id === "vm-choose")
      document.querySelector<HTMLButtonElement>(".machine-picker")?.click()
    if (id === "vm-delete" && w.name !== null && title !== null) {
      setKeepSaves(false)
      setDeleting({ name: w.name, title, live: machineLive(phase) })
    }
    if (id === "vm-start") run("start")
    if (id === "vm-stop") setConfirm({ kind: "stop" })
    if (id === "vm-reboot") setConfirm({ kind: "reboot" })
    if (id === "vm-kill") setConfirm({ kind: "kill" })
    if (id === "vm-pause") run("pause")
    if (id === "vm-resume") run(phase === "asleep" ? "wake" : "resume")
    if (id === "vm-sleep") run("sleep")
    if (id === "vm-lock") run("lock")
    if (id === "vm-save") run("save")
    if (id === "vm-files") filesWindow()
    if (id === "vm-files-menu") filesMenu()
    if (id === "vm-shells") terminalMenu()
    if (id === "vm-share") {
      const anchor = [
        ...document.querySelectorAll<HTMLButtonElement>(".toolbar button"),
      ].find((b) => b.getAttribute("aria-label") === t("action.share"))
      if (anchor !== undefined) togglePanel("share", anchor)
    }
    const preset = screenPresetFromMenu(id)
    if (preset !== null) {
      const screen = document.querySelector<HTMLElement>(".screen")
      if (screen !== null) {
        const rect = screen.getBoundingClientRect()
        setDisplaySize(
          { width: rect.width, height: rect.height },
          presetDisplaySize(preset, pixelRatio()),
        ).catch((error: unknown) => {
          setNotice({
            tone: "error",
            title: t("screen.sizeFailed"),
            detail: errorMessage(error),
          })
        })
      }
    }
    if (id === "view-actual-size") setActualSize((v) => !v)
    if (id === "view-screen-sharing") void w.openScreenSharing()
    if (id === "view-details") setDetailsOpen((v) => !v)
    if (id === "view-pause-overlay") changePauseOverlay(!pauseOverlay)
    if (id === "settings") {
      setKeyboardCaptured(false)
      setOpen(null)
      setSettingsOpen(true)
    }
    if (id === "new-terminal") terminal(null)
    if (id === "release-keyboard") setKeyboardCaptured(false)
    if (id === "allow-system-keys") {
      setKeyboardCaptured(false)
      setAskSystemKeys("menu")
    }
    if (
      id === "capture-keyboard" ||
      id === "send-windows-key" ||
      id === "send-ctrl-alt-delete"
    ) {
      const rule = inputRef.current
      if (!showScreen || !rule.forward) {
        if (rule.why !== null) setNotice({ tone: "notice", title: t(rule.why) })
      } else if (id === "capture-keyboard") requestCapture()
      else if (id === "send-windows-key") screen.current?.sendWindowsKey()
      else screen.current?.sendCtrlAltDelete()
    }
    if (id === "rename-window") setRenaming(true)
    if (id === "checkpoints") toggleCheckpoints()
    if (id === "install-cli") void install()
    if (id === "reference") {
      setReference({ text: null })
      winvm("help")
        .then((out) => {
          setReference({ text: outputText(out) })
        })
        .catch((e: unknown) => {
          setReference({ text: errorMessage(e) })
        })
    }
  }
  useEffect(
    () =>
      onMenu((id) => {
        menuHandler.current(id)
      }),
    [],
  )

  useEffect(() => {
    const openTarget = (): void => {
      takeNotificationTarget().then(
        (target) => {
          const section = sectionOf(target)
          if (section === null) return
          menuHandler.current("settings")
          setSettingsFocus(section)
        },
        () => undefined,
      )
    }
    openTarget()
    return onNotificationOpen(openTarget)
  }, [])

  useEffect(() => {
    if (w.cliPath !== null)
      setNotice({ tone: "notice", title: t("cli.done", { path: w.cliPath }) })
  }, [w.cliPath])

  useEffect(() => {
    if (notice?.tone !== "notice") return
    const timer = setTimeout(() => {
      setNotice(null)
    }, NOTICE_DISMISS_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [notice])

  const stopSharing = useCallback((): void => {
    setSharing({ starting: true, error: null })
    shareStop().then(
      () => {
        setShare(null)
        setSharing({ starting: false, error: null })
      },
      (error: unknown) => {
        setSharing({ starting: false, error: errorMessage(error) })
      },
    )
  }, [])

  useEffect(
    () =>
      onMcpHttpStopped(() => {
        setShare(null)
        setSharing({ starting: false, error: null })
      }),
    [],
  )

  useEffect(() => {
    if (shareMustStop(share, w.name, live) && !sharing.starting) stopSharing()
  }, [live, share, sharing.starting, stopSharing, w.name])

  const startSharing = (): void => {
    if (w.name === null) return
    setSharing({ starting: true, error: null })
    shareStart(w.name)
      .then((out) => {
        const got = parseShare(out.stdout)
        setShare(got)
        setSharing({
          starting: false,
          error: got === null ? outputText(out) : null,
        })
      })
      .catch((e: unknown) => {
        setSharing({ starting: false, error: errorMessage(e) })
      })
  }

  const filesWindow = (): void => {
    setOpen(null)
    if (w.name !== null)
      openFiles(w.name, titles[w.name] ?? null).catch((e: unknown) => {
        setNotice({
          tone: "error",
          title: t("files.openFailed"),
          detail: errorMessage(e),
        })
      })
  }

  const filesMenu = (): void => {
    const instance = w.name
    if (instance === null) return
    const finder = (
      label: string,
      place: string,
      share: GuestShare,
    ): Action => ({
      kind: "action",
      label: GUEST_FOLDERS_IN_FINDER
        ? label
        : t("files.finder.soon", { label }),
      enabled: GUEST_FOLDERS_IN_FINDER && finding === null,
      run: () => {
        setFinding(place)
        openShareInFinder(instance, share)
          .catch((e: unknown) => {
            setNotice({
              tone: "error",
              title: t("files.finder.failed"),
              detail: errorMessage(e),
            })
          })
          .finally(() => {
            setFinding(null)
          })
      },
    })
    popupActions([
      { kind: "action", label: t("files.menu.window"), run: filesWindow },
      { kind: "separator" },
      finder(t("files.finder.home"), t("files.finder.homePlace"), "home"),
      finder(t("files.finder.drive", { drive: "C:\\" }), "C:\\", "c"),
    ]).catch((e: unknown) => {
      setNotice({
        tone: "error",
        title: t("files.openFailed"),
        detail: errorMessage(e),
      })
    })
  }

  const togglePanel = (id: PanelId, anchor: HTMLElement): void => {
    if (id === "files") filesWindow()
    else setOpen((cur) => (cur?.id === id ? null : { id, anchor }))
  }
  const closePanel = useCallback(() => {
    setOpen(null)
  }, [])

  const changeClosePolicy = (policy: ClosePolicy): void => {
    const target = w.name
    if (target === null || settingClosePolicy) return
    setClosePolicyError(null)
    setSettingClosePolicy(true)
    void w.setClosePolicy(policy).then((why) => {
      setSettingClosePolicy(false)
      setClosePolicyError(why === null ? null : { name: target, text: why })
    })
  }

  const getWindows = (): void => {
    dispatchWindowsSetup({ kind: "downloadStarted" })
    downloadWindowsMedia((progress) => {
      dispatchWindowsSetup({ kind: "downloadProgressed", progress })
    })
      .then((path) => {
        dispatchWindowsSetup({ kind: "downloadSucceeded", path })
      })
      .catch((error: unknown) => {
        trace(`Windows download failed: ${errorMessage(error)}`)
        dispatchWindowsSetup({
          kind: "downloadFailed",
          reason: downloadFailureReason({
            detail: isSidecarError(error) ? error.failure.detail : null,
            message: errorMessage(error),
          }),
        })
      })
  }

  const chooseWindowsIso = (): void => {
    pickWindowsIso(t("media.chooseTitle"))
      .then((path) => {
        if (path !== null)
          dispatchWindowsSetup({ kind: "selectedExternal", path })
      })
      .catch((error: unknown) => {
        trace(`Choosing a Windows installer failed: ${errorMessage(error)}`)
      })
  }

  const startBuiltWindows = (retry: boolean): void => {
    if (retry) dispatchWindowsSetup({ kind: "startRetry" })
    void w
      .refresh()
      .then(async () => await w.act("start"))
      .then((result) => {
        dispatchWindowsSetup({
          kind:
            result !== null && result.code === 0
              ? "startSucceeded"
              : "startFailed",
        })
      })
      .catch((error: unknown) => {
        trace(`Starting the new Windows machine failed: ${errorMessage(error)}`)
        dispatchWindowsSetup({ kind: "startFailed" })
      })
  }

  const buildWindows = (): void => {
    const selection =
      windowsSetup.kind === "ready"
        ? windowsSetup.selection
        : windowsSetup.kind === "failed" && windowsSetup.at === "build"
          ? windowsSetup.selection
          : null
    if (selection === null) return
    dispatchWindowsSetup({ kind: "buildStarted" })
    buildWindowsImage(selection.path, (progress) => {
      dispatchWindowsSetup({ kind: "buildProgressed", progress })
    })
      .then(async (out) => {
        if (out.code !== 0) {
          trace(`Windows image build failed: ${outputText(out)}`)
          dispatchWindowsSetup({ kind: "buildFailed" })
          return
        }
        await loadFirstRunImages()
        dispatchWindowsSetup({ kind: "buildSucceeded" })
        startBuiltWindows(false)
      })
      .catch((error: unknown) => {
        trace(`Windows image build failed: ${errorMessage(error)}`)
        dispatchWindowsSetup({ kind: "buildFailed" })
      })
  }

  const frame = {
    "--display-ratio": String(display.width / display.height),
    "--display-width": `${String(display.width)}px`,
  } as CSSProperties

  return (
    <div
      className="viewer"
      data-busy={protectedBusy}
      {...(checkpoints ? { inert: "" } : {})}
    >
      {fixtureLabel !== null && (
        <div className="fixture-label" role="status">
          TEST - {fixtureLabel}
        </div>
      )}
      <div className="busybar" aria-hidden="true" />
      <Toolbar
        mode={setupMode ? "setup" : "machine"}
        picker={{
          names: w.names,
          name: w.name,
          titles,
          phases: w.phases,
          phase,
          renaming,
          onRenamed: renamed,
          onSelect: w.select,
          onNew: openNew,
          onRename: () => {
            setRenaming(true)
          },
          onDelete: () => {
            if (w.name === null || title === null) return
            setKeepSaves(false)
            setDeleting({ name: w.name, title, live: machineLive(phase) })
          },
        }}
        phase={phase}
        activity={activity}
        controls={c}
        guestReady={guestReady}
        terminalBlocked={blocked}
        canCheckpoints={
          w.name !== null && phase !== null && phase !== "missing"
        }
        checkpointsOpen={checkpoints}
        canShare={phase !== null && phase !== "missing"}
        sharing={activeShare !== null}
        actualSize={actualSize}
        canActualSize={!resizable}
        open={open?.id ?? null}
        detailsOpen={detailsOpen}
        keyboardCaptured={keyboardCaptured}
        input={input}
        keyboardReleased={released}
        systemKeys={systemKeys}
        onStart={() => {
          run("start")
        }}
        onShutDown={() => {
          setConfirm({ kind: "stop" })
        }}
        onRestart={() => {
          setConfirm({ kind: "reboot" })
        }}
        onPause={() => {
          run("pause")
        }}
        onResume={() => {
          run(phase === "asleep" ? "wake" : "resume")
        }}
        onPauseMenu={openPauseMenu}
        onOpen={togglePanel}
        onTerminal={() => {
          terminal(null)
        }}
        onTerminalMenu={terminalMenu}
        onFilesMenu={filesMenu}
        onCheckpoints={openCheckpoints}
        onCheckpointsMenu={checkpointsMenu}
        onActualSize={() => {
          setActualSize((a) => !a)
        }}
        onScreenSharing={() => void w.openScreenSharing()}
        onDetails={() => {
          setDetailsOpen((o) => !o)
        }}
        onKeyboardCapture={() => {
          if (keyboardCaptured) setKeyboardCaptured(false)
          else requestCapture()
        }}
      />

      <div className="stage">
        <div className="display-area">
          <Notices
            failure={w.failure}
            session={sessionEnd}
            closeFailed={closeFailed}
            finding={finding}
            notice={notice}
            copyJob={copies.job}
            copyResult={copies.result}
            checks={w.checks}
            operating={operating}
            statusError={w.statusError}
            onDismissFailure={w.dismissFailure}
            onDismissCloseFailed={close.cancel}
            onDismissNotice={() => {
              setNotice(null)
            }}
            onDismissCopy={copies.dismiss}
            onReveal={(path) => {
              void revealInFinder(path)
            }}
            onSetup={() => {
              run("setup")
            }}
          />

          <div className="display-fit">
            <div
              className={cx(
                "display",
                actualSize && !resizable && "display--actual",
                resizable && showScreen && !setupMode && "display--live",
                (!showScreen || setupMode) && "display--fill",
                (showScreen || bridging) && "display--on",
                dropping && "display--drop",
              )}
              style={frame}
            >
              {showScreen && (
                <Screen
                  ref={screen}
                  connection={w.connection}
                  keyboardCaptured={keyboardCaptured}
                  onKeyboardCaptured={(next) => {
                    if (next) requestCapture()
                    else setKeyboardCaptured(false)
                  }}
                  onSystemKeys={noteSystemKeys}
                  forwardInput={
                    input.forward && !settingsOpen && !checkpoints && !setupMode
                  }
                  resizable={resizable}
                  onGuestSize={resizeGuest}
                  frozen={frozen}
                  ready={guestReady && !checkpoints && !setupMode}
                  asleep={phase === "asleep"}
                  waking={w.busy === "wake"}
                  onWake={wake}
                  overlay={pauseOverlay}
                  onInput={() => inputNotes?.seen(Date.now())}
                  onFirstFrame={() => {
                    dispatchWindowsSetup({ kind: "desktopReady" })
                  }}
                />
              )}
              {setupMode ? (
                <WindowsMediaSetup
                  state={windowsSetup}
                  onDownload={getWindows}
                  onChoose={chooseWindowsIso}
                  onBuild={buildWindows}
                  onStart={() => {
                    startBuiltWindows(true)
                  }}
                  onDisplayRetry={() => {
                    dispatchWindowsSetup({ kind: "displayRetry" })
                    screen.current?.reconnect()
                  }}
                  onOpenMicrosoft={() => {
                    openLink(MICROSOFT_WINDOWS_URL).catch((error: unknown) => {
                      trace(
                        `Opening Microsoft's download page failed: ${errorMessage(error)}`,
                      )
                    })
                  }}
                />
              ) : !showScreen ? (
                bridging ? (
                  <div className="screen" aria-hidden="true" />
                ) : (
                  <Overview
                    instance={w.name}
                    title={title ?? undefined}
                    hasTitle={w.name !== null && titles[w.name] != null}
                    onRename={w.name === null ? undefined : rename}
                    phase={phase}
                    status={w.status}
                    steps={steps}
                    canStart={c.start}
                    onStart={() => {
                      run("start")
                    }}
                  />
                )
              ) : null}
              {dropping && (
                <div className="display__drop" aria-hidden="true">
                  <p>
                    {t("files.dropOn", { folder: t("files.place.desktop") })}
                  </p>
                </div>
              )}
              <OperationOverlay operation={w.operation} />
            </div>
          </div>
        </div>

        {detailsOpen && (
          <Panel
            status={w.status}
            checks={w.checks}
            checksError={w.checksError}
            last={w.last}
            usage={usage}
            usageContext={usageContext}
            held={held}
            canForceStop={live && !operating}
            protecting={operating || w.busy !== null}
            onProtect={() => {
              void protect()
            }}
            sharedFolder={sharedFolder}
            machineInfo={machineInfo}
            guestReady={guestReady}
            closePolicy={w.status?.closePolicy ?? "ask"}
            closePolicyBusy={operating || settingClosePolicy}
            closePolicyError={
              closePolicyError !== null && closePolicyError.name === w.name
                ? closePolicyError.text
                : null
            }
            onClosePolicy={changeClosePolicy}
            onForceStop={() => {
              setConfirm({ kind: "kill" })
            }}
          />
        )}
      </div>

      {open !== null && w.name !== null && (
        <Popover
          anchor={open.anchor}
          label={t(PANEL_LABEL[open.id])}
          onClose={closePanel}
        >
          {open.id === "share" && (
            <SharePanel
              guestReady={guestReady}
              share={activeShare}
              starting={sharing.starting}
              error={sharing.error}
              onStart={startSharing}
              onStop={stopSharing}
            />
          )}
        </Popover>
      )}

      {reference !== null && (
        <ReferenceDialog
          text={reference.text}
          onClose={() => {
            setReference(null)
          }}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          key={w.name}
          instance={w.name}
          names={w.names}
          title={title ?? t("app.name")}
          machineInfo={machineInfo}
          pauseOverlay={pauseOverlay}
          onPauseOverlay={changePauseOverlay}
          systemKeys={systemKeys}
          onAllowSystemKeys={allowSystemKeys}
          focus={settingsFocus}
          onClose={() => {
            setSettingsOpen(false)
            setSettingsFocus(null)
          }}
        />
      )}

      {checkpoints && w.name !== null && (
        <CheckpointCanvas
          instance={w.name}
          machine={title ?? w.name}
          phase={phase}
          busy={operating}
          aspect={display.width / display.height}
          liveSource={liveSource}
          run={(verb, arg, options) => w.act(verb, arg, options)}
          closeRequest={closeCheckpoints}
          onClosed={() => {
            setCheckpoints(false)
          }}
        />
      )}

      <ConfirmDialog
        open={askSystemKeys !== null}
        title={t("systemKeys.title")}
        body={
          <>
            <p>{t("systemKeys.why")}</p>
            <p>{t("systemKeys.without")}</p>
          </>
        }
        confirmLabel={t("systemKeys.open")}
        cancelLabel={t(
          askSystemKeys === "capture" ? "confirm.cancel" : "systemKeys.notNow",
        )}
        {...(askSystemKeys === "capture" && {
          secondaryLabel: t("systemKeys.captureAnyway"),
          onSecondary: () => {
            systemKeysAsked.current = true
            setAskSystemKeys(null)
            setKeyboardCaptured(true)
          },
        })}
        onCancel={() => {
          setAskSystemKeys(null)
        }}
        onConfirm={() => {
          systemKeysAsked.current = true
          setAskSystemKeys(null)
          allowSystemKeys()
        }}
      />

      <ConfirmDialog
        open={confirm !== null}
        title={confirm === null ? "" : t(`confirm.${confirm.kind}.title`)}
        body={
          confirm === null ? "" : <p>{t(`confirm.${confirm.kind}.body`)}</p>
        }
        confirmLabel={confirm === null ? "" : t(CONFIRM_ACTION[confirm.kind])}
        cancelLabel={t("confirm.cancel")}
        tone={
          confirm?.kind === "stop" || confirm?.kind === "kill"
            ? "danger"
            : "default"
        }
        onCancel={() => {
          setConfirm(null)
        }}
        onConfirm={() => {
          const chosen = confirm
          setConfirm(null)
          if (chosen === null) return
          setOpen(null)
          run(chosen.kind)
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        title={
          deleting === null
            ? ""
            : t("machine.deleteTitle", { title: deleting.title })
        }
        body={
          deleting === null ? (
            ""
          ) : (
            <DeleteMachineBody
              deleting={deleting}
              keepSaves={keepSaves}
              busy={deleteBusy}
              onKeepSaves={setKeepSaves}
            />
          )
        }
        confirmLabel={
          deleting?.live === true
            ? t("machine.deleteLive")
            : t("machine.deleteConfirm")
        }
        cancelLabel={t("confirm.cancel")}
        tone="danger"
        busy={deleteBusy}
        onCancel={() => {
          setDeleting(null)
        }}
        onConfirm={() =>
          deleting === null ? undefined : deleteMachine(deleting)
        }
      />

      <NewMachineDialog
        open={newOpen}
        names={w.names}
        images={images}
        busy={creating}
        error={createError}
        onCreate={createMachine}
        onCancel={() => {
          setNewOpen(false)
        }}
      />

      <ClosePolicyDialog
        state={close.state}
        session={close.session}
        onChoose={close.choose}
        onRemember={close.setRemember}
        onCancel={close.cancel}
      />
    </div>
  )
}
