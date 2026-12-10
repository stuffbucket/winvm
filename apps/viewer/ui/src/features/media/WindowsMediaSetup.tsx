import type { JSX } from "react"
import { Button } from "../../components/Button"
import { Callout } from "../../components/Callout"
import { Icon } from "../../components/Icon"
import { t } from "../../i18n"
import { MICROSOFT_WINDOWS_URL } from "./constants"
import type {
  MediaSelection,
  WindowsBuildProgress,
  WindowsSetupState,
} from "./state"

interface WindowsMediaSetupProps {
  readonly state: WindowsSetupState
  onDownload: () => void
  onChoose: () => void
  onBuild: () => void
  onStart: () => void
  onDisplayRetry: () => void
  onOpenMicrosoft: () => void
}

const PERCENT = 100

const BUILD_STAGES: readonly WindowsBuildProgress["kind"][] = [
  "checking",
  "preparing",
  "creatingDisk",
  "installing",
  "finishing",
]

const fileName = (path: string): string =>
  path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

function Activity(): JSX.Element {
  return (
    <div className="media-activity" aria-hidden="true">
      <span />
    </div>
  )
}

function BuildSteps({
  current,
}: {
  readonly current: WindowsBuildProgress["kind"]
}): JSX.Element {
  const at = BUILD_STAGES.indexOf(current)
  return (
    <ol className="steps media-steps">
      {BUILD_STAGES.map((stage, index) => {
        const state = index < at ? "done" : index === at ? "current" : "pending"
        return (
          <li
            key={stage}
            className={`step step--${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="step__mark" aria-hidden="true">
              {state === "done" && <Icon name="check" />}
            </span>
            {t(`media.stage.${stage}`)}
          </li>
        )
      })}
    </ol>
  )
}

function Selection({
  selection,
}: {
  readonly selection: MediaSelection
}): JSX.Element {
  return (
    <div className="media-selection">
      <span className="media-selection__mark" aria-hidden="true">
        <Icon name="check" />
      </span>
      <div>
        <p className="media-selection__label">{t("media.selected")}</p>
        <p className="media-selection__name">{fileName(selection.path)}</p>
      </div>
    </div>
  )
}

function Welcome({
  state,
  onDownload,
  onChoose,
  onOpenMicrosoft,
}: {
  readonly state: Extract<
    WindowsSetupState,
    { readonly kind: "welcome" | "failed" }
  >
  onDownload: () => void
  onChoose: () => void
  onOpenMicrosoft: () => void
}): JSX.Element {
  return (
    <>
      <h1 className="overview__title">{t("media.welcome.title")}</h1>
      <p className="media-setup__lead">{t("media.welcome.lead")}</p>
      {state.kind === "failed" && state.at === "download" && (
        <Callout
          tone="error"
          title={t(`media.downloadFailed.title.${state.reason}`)}
        >
          {t(`media.downloadFailed.${state.reason}`)}{" "}
          <a
            href={MICROSOFT_WINDOWS_URL}
            onClick={(event) => {
              event.preventDefault()
              onOpenMicrosoft()
            }}
          >
            {t("media.downloadFailed.openMicrosoft")}
          </a>
        </Callout>
      )}
      {state.kind === "welcome" && state.notice === "cancelled" && (
        <Callout tone="notice">{t("media.cancelled")}</Callout>
      )}
      <div className="media-choices">
        <section className="media-choice">
          <h2>{t("media.microsoft.title")}</h2>
          <p>{t("media.microsoft.body")}</p>
          <div className="actions media-choice__actions">
            <Button variant="primary" onClick={onDownload}>
              <Icon name="download" />
              {t("media.microsoft.action")}
            </Button>
          </div>
        </section>
        <section className="media-choice">
          <h2>{t("media.existing.title")}</h2>
          <p>{t("media.existing.body")}</p>
          <div className="actions media-choice__actions">
            <Button onClick={onChoose}>{t("media.existing.action")}</Button>
          </div>
        </section>
      </div>
    </>
  )
}

function Ready({
  state,
  onBuild,
  onChoose,
}: {
  readonly state:
    | Extract<WindowsSetupState, { readonly kind: "ready" }>
    | Extract<
        WindowsSetupState,
        { readonly kind: "failed"; readonly at: "build" }
      >
  onBuild: () => void
  onChoose: () => void
}): JSX.Element {
  const selection = state.selection
  return (
    <>
      <h1 className="overview__title">{t("media.ready.title")}</h1>
      {state.kind === "failed" && (
        <Callout tone="error" title={t("media.buildFailed.title")}>
          {t("media.buildFailed.body")}
        </Callout>
      )}
      <Selection selection={selection} />
      <p className="media-setup__lead">
        {selection.source === "external"
          ? t("media.ready.external")
          : t("media.ready.managed")}
      </p>
      <div className="actions media-ready__actions">
        <Button variant="primary" onClick={onBuild}>
          <Icon name="play" />
          {state.kind === "failed"
            ? t("media.build.retry")
            : t("media.build.action")}
        </Button>
        <Button onClick={onChoose}>{t("media.existing.change")}</Button>
      </div>
    </>
  )
}

export function WindowsMediaSetup({
  state,
  onDownload,
  onChoose,
  onBuild,
  onStart,
  onDisplayRetry,
  onOpenMicrosoft,
}: WindowsMediaSetupProps): JSX.Element {
  let body: JSX.Element
  if (
    state.kind === "welcome" ||
    (state.kind === "failed" && state.at === "download")
  ) {
    body = (
      <Welcome
        state={state}
        onDownload={onDownload}
        onChoose={onChoose}
        onOpenMicrosoft={onOpenMicrosoft}
      />
    )
  } else if (state.kind === "acquiring") {
    const percent =
      state.step === "downloading" && state.total !== null
        ? Math.min(
            PERCENT,
            Math.floor((state.received / state.total) * PERCENT),
          )
        : null
    body = (
      <>
        <h1 className="overview__title">{t("media.acquiring.title")}</h1>
        <p className="media-setup__lead" role="status" aria-live="polite">
          {percent === null
            ? t(`media.acquiring.${state.step}`)
            : t("media.acquiring.progress", { percent })}
        </p>
        {state.step === "downloading" && state.total !== null ? (
          <progress
            className="media-download-progress"
            max={state.total}
            value={state.received}
          />
        ) : (
          <Activity />
        )}
      </>
    )
  } else if (
    state.kind === "ready" ||
    (state.kind === "failed" && state.at === "build")
  ) {
    body = <Ready state={state} onBuild={onBuild} onChoose={onChoose} />
  } else if (state.kind === "building") {
    body = (
      <>
        <h1 className="overview__title">{t("media.building.title")}</h1>
        <p className="media-setup__lead">{t("media.building.lead")}</p>
        <Activity />
        <div role="status" aria-live="polite" className="media-build-status">
          {t(`media.stage.${state.stage}`)}
        </div>
        <BuildSteps current={state.stage} />
      </>
    )
  } else if (state.kind === "failed" && state.at === "start") {
    body = (
      <>
        <h1 className="overview__title">{t("media.startFailed.title")}</h1>
        <Callout tone="error">{t("media.startFailed.body")}</Callout>
        <div className="actions">
          <Button variant="primary" onClick={onStart}>
            <Icon name="play" />
            {t("media.startFailed.action")}
          </Button>
        </div>
      </>
    )
  } else if (state.kind === "failed") {
    body = (
      <>
        <h1 className="overview__title">{t("media.displayFailed.title")}</h1>
        <Callout tone="error">{t("media.displayFailed.body")}</Callout>
        <div className="actions">
          <Button variant="primary" onClick={onDisplayRetry}>
            {t("media.displayFailed.action")}
          </Button>
        </div>
      </>
    )
  } else {
    const stage = state.step === "machine" ? "starting" : "display"
    body = (
      <>
        <h1 className="overview__title">{t(`media.${stage}.title`)}</h1>
        <p className="media-setup__lead" role="status">
          {t(`media.${stage}.body`)}
        </p>
        <Activity />
      </>
    )
  }

  return (
    <div className="overview overview--media">
      <div className="overview__content media-setup">{body}</div>
    </div>
  )
}
