import type { JSX, ReactNode } from "react"

import { t } from "../../i18n"
import { Callout } from "../Callout"
import { Icon } from "../Icon"
import type { Problem, SaveState } from "./save"

function words(state: SaveState): string | null {
  if (state.kind === "saving") return t("settings.status.saving")
  if (state.kind === "confirming") return t("settings.status.confirming")
  if (state.kind === "saved") return t("settings.status.saved")
  return null
}

export function SaveStatus({
  state,
}: {
  readonly state: SaveState
}): JSX.Element {
  const said = words(state)
  return (
    <span
      className="save-status"
      role="status"
      data-state={state.kind}
      data-active={said === null ? undefined : true}
    >
      {state.kind === "saved" && <Icon name="check" />}
      {said ?? ""}
    </span>
  )
}

export function ProblemNote({
  problem,
  action,
}: {
  readonly problem: Problem
  readonly action?: ReactNode
}): JSX.Element {
  return (
    <Callout
      tone={problem.tone}
      title={problem.message}
      className="problem-note"
      action={action}
    >
      {problem.detail !== null && problem.detail !== problem.message && (
        <details className="callout__details">
          <summary>{t("settings.details")}</summary>
          <pre className="problem-note__raw">{problem.detail}</pre>
        </details>
      )}
    </Callout>
  )
}
