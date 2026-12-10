import type { JSX } from "react"
import type { SystemKeys } from "../../backend"
import { Icon, type IconName } from "../../components/Icon"
import { t } from "../../i18n"
import { type Controls, isFrozen, isLivePhase, type Phase } from "../../model"
import {
  MachinePicker,
  type MachinePickerProps,
} from "../machines/MachinePicker"
import type { InputRule } from "../screen/input"

export type PanelId = "files" | "share"

interface ToolbarProps {
  readonly mode: "machine" | "setup"
  readonly picker: MachinePickerProps
  readonly phase: Phase | null
  readonly activity: string | null
  readonly controls: Controls
  readonly guestReady: boolean
  readonly terminalBlocked: string | null
  readonly canCheckpoints: boolean
  readonly checkpointsOpen: boolean
  readonly canShare: boolean
  readonly sharing: boolean
  readonly actualSize: boolean
  readonly canActualSize: boolean
  readonly open: PanelId | null
  readonly detailsOpen: boolean
  readonly keyboardCaptured: boolean
  readonly input: InputRule
  readonly keyboardReleased: string | null
  readonly systemKeys: SystemKeys | null
  onStart: () => void
  onShutDown: () => void
  onRestart: () => void
  onPause: () => void
  onResume: () => void
  onPauseMenu: () => void
  onOpen(id: PanelId, button: HTMLElement): void
  onTerminal: () => void
  onTerminalMenu: () => void
  onFilesMenu: () => void
  onCheckpoints: () => void
  onCheckpointsMenu: () => void
  onActualSize: () => void
  onScreenSharing: () => void
  onDetails: () => void
  onKeyboardCapture: () => void
}

interface ToolButtonProps {
  readonly icon: IconName
  readonly label: string
  readonly enabled: boolean
  readonly pressed?: boolean | undefined
  readonly expanded?: boolean
  readonly title?: string | undefined
  onClick: (button: HTMLElement) => void
}

function ToolButton({
  icon,
  label,
  enabled,
  pressed,
  expanded,
  title,
  onClick,
}: ToolButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon"
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      disabled={!enabled}
      onClick={(e) => {
        onClick(e.currentTarget)
      }}
    >
      <Icon name={icon} />
    </button>
  )
}

function TerminalButton({
  blocked,
  onOpen,
  onMenu,
}: {
  readonly blocked: string | null
  onOpen: () => void
  onMenu: () => void
}): JSX.Element {
  const label = t("action.terminal")
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon"
      aria-label={label}
      aria-haspopup="menu"
      title={blocked === null ? t("terminal.tip") : t(blocked)}
      disabled={blocked !== null}
      onClick={(e) => {
        if (e.altKey) onMenu()
        else onOpen()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        if (blocked === null) onMenu()
      }}
    >
      <Icon name="terminal" />
    </button>
  )
}

function PauseButton({
  phase,
  c,
  onPause,
  onResume,
  onMenu,
}: {
  readonly phase: Phase | null
  readonly c: Controls
  onPause: () => void
  onResume: () => void
  onMenu: () => void
}): JSX.Element {
  const frozen = isFrozen(phase)
  const label = t(
    phase === "asleep"
      ? "action.wake"
      : frozen
        ? "action.resume"
        : "action.pause",
  )
  const enabled = frozen ? c.resume : c.pause
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon"
      aria-label={label}
      aria-haspopup="menu"
      title={t("power.tip", { action: label })}
      disabled={!enabled}
      onClick={(e) => {
        if (e.altKey) onMenu()
        else if (frozen) onResume()
        else onPause()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu()
      }}
    >
      <Icon name={frozen ? "play" : "pause"} />
    </button>
  )
}

function FilesButton({
  enabled,
  onOpen,
  onMenu,
}: {
  readonly enabled: boolean
  onOpen: () => void
  onMenu: () => void
}): JSX.Element {
  const label = t("action.files")
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon"
      aria-label={label}
      aria-haspopup="menu"
      title={t("files.tip")}
      disabled={!enabled}
      onClick={(e) => {
        if (e.altKey) onMenu()
        else onOpen()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        if (enabled) onMenu()
      }}
    >
      <Icon name="folder" />
    </button>
  )
}

function CheckpointsButton({
  enabled,
  open,
  onOpen,
  onMenu,
}: {
  readonly enabled: boolean
  readonly open: boolean
  onOpen: () => void
  onMenu: () => void
}): JSX.Element {
  const label = t("action.checkpoints")
  return (
    <button
      type="button"
      className="btn btn--ghost btn--icon"
      aria-label={label}
      aria-haspopup="menu"
      aria-pressed={open}
      title={t("checkpoints.tip")}
      disabled={!enabled}
      onClick={(e) => {
        if (e.altKey) onMenu()
        else onOpen()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        if (enabled) onMenu()
      }}
    >
      <Icon name="history" />
    </button>
  )
}

export const capturedLabel = (systemKeys: SystemKeys | null): string =>
  systemKeys === "needsPermission" || systemKeys === "unavailable"
    ? "input.capturedPartial"
    : "input.captured"

export function Toolbar(p: ToolbarProps): JSX.Element {
  if (p.mode === "setup")
    return (
      <header className="toolbar toolbar--setup" data-tauri-drag-region>
        <div className="toolbar__lead" data-tauri-drag-region />
      </header>
    )

  const c = p.controls
  const live = isLivePhase(p.phase)
  const panel = (
    id: PanelId,
    icon: IconName,
    label: string,
    enabled: boolean,
    pressed?: boolean,
  ): JSX.Element => (
    <ToolButton
      icon={icon}
      label={label}
      enabled={enabled}
      pressed={pressed}
      expanded={p.open === id}
      onClick={(b) => {
        p.onOpen(id, b)
      }}
    />
  )
  return (
    <header className="toolbar" data-tauri-drag-region>
      <div className="toolbar__lead" data-tauri-drag-region>
        <MachinePicker {...p.picker} />
        {p.activity !== null && (
          <span
            className="toolbar__activity"
            data-tauri-drag-region
            role="status"
          >
            {p.activity}
          </span>
        )}
      </div>

      <div className="toolbar__group">
        {live ? (
          <ToolButton
            icon="power"
            label={t("action.shutDown")}
            enabled={c.shutDown}
            onClick={p.onShutDown}
          />
        ) : (
          <ToolButton
            icon="play"
            label={t("action.start")}
            enabled={c.start}
            onClick={p.onStart}
          />
        )}
        <ToolButton
          icon="restart"
          label={t("action.restart")}
          enabled={c.restart}
          onClick={p.onRestart}
        />
        <PauseButton
          key={isFrozen(p.phase) ? "resume" : "pause"}
          phase={p.phase}
          c={c}
          onPause={p.onPause}
          onResume={p.onResume}
          onMenu={p.onPauseMenu}
        />
      </div>

      <span className="toolbar__divider" aria-hidden="true" />

      <div className="toolbar__group">
        <TerminalButton
          blocked={p.terminalBlocked}
          onOpen={p.onTerminal}
          onMenu={p.onTerminalMenu}
        />
        <FilesButton
          enabled={p.guestReady}
          onOpen={() => {
            p.onOpen("files", document.body)
          }}
          onMenu={p.onFilesMenu}
        />
        <CheckpointsButton
          enabled={p.canCheckpoints}
          open={p.checkpointsOpen}
          onOpen={p.onCheckpoints}
          onMenu={p.onCheckpointsMenu}
        />
        {panel(
          "share",
          "agent",
          t("action.share"),
          p.canShare || p.sharing,
          p.sharing,
        )}
      </div>

      <span className="toolbar__divider" aria-hidden="true" />

      <div className="toolbar__group">
        <ToolButton
          icon="keyboard"
          label={t(p.keyboardCaptured ? "input.release" : "input.capture")}
          enabled={c.screen && p.input.capture === "allowed"}
          title={p.input.why !== null && c.screen ? t(p.input.why) : undefined}
          pressed={p.keyboardCaptured}
          onClick={p.onKeyboardCapture}
        />
        {p.keyboardCaptured ? (
          <span
            className="toolbar__capture-status"
            title={t(capturedLabel(p.systemKeys))}
          >
            {t(capturedLabel(p.systemKeys))}
          </span>
        ) : (
          p.keyboardReleased !== null && (
            <span
              className="toolbar__capture-status toolbar__capture-status--released"
              role="status"
              title={t(p.keyboardReleased)}
            >
              {t(p.keyboardReleased)}
            </span>
          )
        )}
        <ToolButton
          icon="fit"
          label={t("action.actualSize")}
          enabled={c.screen && p.canActualSize}
          pressed={p.actualSize && p.canActualSize}
          onClick={p.onActualSize}
        />
        <ToolButton
          icon="screenSharing"
          label={t("action.screenSharing")}
          enabled={c.screen}
          onClick={p.onScreenSharing}
        />
        <ToolButton
          icon="panel"
          label={t("action.details")}
          enabled
          pressed={p.detailsOpen}
          onClick={p.onDetails}
        />
      </div>
    </header>
  )
}
