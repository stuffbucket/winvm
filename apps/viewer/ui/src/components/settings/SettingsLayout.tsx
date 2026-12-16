import {
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useId,
} from "react"

import { t } from "../../i18n"
import { Button } from "../Button"
import { cx } from "../cx"
import { ProblemNote, SaveStatus } from "./SaveStatus"
import type { Problem, SaveState } from "./save"

interface RowIds {
  readonly label: string
  readonly hint: string | undefined
}

const Row = createContext<RowIds | null>(null)

export function useRowLabel(label: string | undefined): {
  readonly "aria-label"?: string
  readonly "aria-labelledby"?: string
  readonly "aria-describedby"?: string
} {
  const row = useContext(Row)
  if (label !== undefined || row === null)
    return label === undefined ? {} : { "aria-label": label }
  return {
    "aria-labelledby": row.label,
    ...(row.hint === undefined ? {} : { "aria-describedby": row.hint }),
  }
}

export function SettingsPane({
  title,
  hint,
  children,
}: {
  readonly title: string
  readonly hint?: ReactNode
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className="settings-pane">
      <header className="settings-pane__header">
        <h3 className="settings-pane__title">{title}</h3>
        {hint !== undefined && <p className="settings-pane__hint">{hint}</p>}
      </header>
      {children}
    </div>
  )
}

export function SettingsGroup({
  label,
  hint,
  footer,
  children,
}: {
  readonly label?: string | undefined
  readonly hint?: ReactNode
  readonly footer?: ReactNode
  readonly children?: ReactNode
}): JSX.Element {
  const id = useId()
  return (
    <section
      className="settings-group"
      aria-labelledby={label === undefined ? undefined : id}
    >
      {label !== undefined && (
        <h4 id={id} className="settings-group__label">
          {label}
        </h4>
      )}
      {hint !== undefined && <p className="settings-group__hint">{hint}</p>}
      {children !== undefined && (
        <div className="settings-group__rows">{children}</div>
      )}
      {footer !== undefined && (
        <div className="settings-group__footer">{footer}</div>
      )}
    </section>
  )
}

export function ProblemRow({
  problem,
  onRetry,
  action,
}: {
  readonly problem: Problem
  readonly onRetry?: (() => void) | undefined
  readonly action?: ReactNode
}): JSX.Element {
  return (
    <div className="settings-row">
      <div className="settings-row__problem">
        <ProblemNote
          problem={problem}
          action={
            (onRetry !== undefined || action !== undefined) && (
              <span className="problem-note__actions">
                {onRetry !== undefined && (
                  <Button size="sm" onClick={onRetry}>
                    {t("settings.tryAgain")}
                  </Button>
                )}
                {action}
              </span>
            )
          }
        />
      </div>
    </div>
  )
}

export function SettingsRow({
  label,
  hint,
  control,
  status,
  mono = false,
  disabled = false,
}: {
  readonly label: ReactNode
  readonly hint?: ReactNode
  readonly control?: ReactNode
  readonly status?: SaveState
  readonly mono?: boolean
  readonly disabled?: boolean
}): JSX.Element {
  const id = useId()
  const ids: RowIds = {
    label: `${id}-label`,
    hint: hint === undefined ? undefined : `${id}-hint`,
  }
  return (
    <Row.Provider value={ids}>
      <div className="settings-row" data-disabled={disabled ? true : undefined}>
        <div className="settings-row__text">
          <span
            id={ids.label}
            className={cx("settings-row__label", mono && "mono")}
          >
            {label}
          </span>
          {hint !== undefined && (
            <span id={ids.hint} className="settings-row__hint">
              {hint}
            </span>
          )}
        </div>
        {(control !== undefined || status !== undefined) && (
          <div className="settings-row__control">
            {status !== undefined && <SaveStatus state={status} />}
            {control}
          </div>
        )}
        {status?.kind === "failed" && (
          <div className="settings-row__problem">
            <ProblemNote problem={status.problem} />
          </div>
        )}
      </div>
    </Row.Provider>
  )
}
