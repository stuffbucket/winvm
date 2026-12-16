import { type JSX, useCallback, useEffect, useRef, useState } from "react"

import {
  allowNotifications,
  errorMessage,
  notificationsStatus,
  onNotificationsChanged,
  openNotificationSettings,
  outputText,
  winvm,
} from "../../backend"
import { t } from "../../i18n"
import {
  DEFAULT_KINDS,
  type Kinds,
  kindArgs,
  NOTICE_KINDS,
  type NoticeKind,
  type NotificationStatus,
  parseKinds,
  parseStatus,
  remedyFor,
  UNKNOWN_STATUS,
} from "./notify"

export function Notifications(): JSX.Element {
  const alive = useRef(true)
  const [status, setStatus] = useState<NotificationStatus | null>(null)
  const [kinds, setKinds] = useState<Kinds | null>(null)
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback((): void => {
    notificationsStatus().then(
      (raw) => {
        if (alive.current) setStatus(parseStatus(raw))
      },
      () => {
        if (alive.current) setStatus(UNKNOWN_STATUS)
      },
    )
  }, [])

  useEffect(() => {
    alive.current = true
    refresh()
    window.addEventListener("focus", refresh)
    const unlisten = onNotificationsChanged(refresh)
    return () => {
      alive.current = false
      window.removeEventListener("focus", refresh)
      unlisten()
    }
  }, [refresh])

  useEffect(() => {
    winvm("settings", "--json").then(
      (out) => {
        if (alive.current)
          setKinds(out.code === 0 ? parseKinds(out.stdout) : DEFAULT_KINDS)
      },
      () => {
        if (alive.current) setKinds(DEFAULT_KINDS)
      },
    )
  }, [])

  const toggle = async (kind: NoticeKind, on: boolean): Promise<void> => {
    if (kinds === null) return
    const before = kinds
    setKinds({ ...kinds, [kind]: on })
    setSaving(true)
    setError(null)
    try {
      const out = await winvm(...kindArgs(kind, on))
      if (!alive.current) return
      if (out.code === 0) setKinds(parseKinds(out.stdout))
      else {
        setKinds(before)
        setError(outputText(out) || t("settings.failed"))
      }
    } catch (e: unknown) {
      if (!alive.current) return
      setKinds(before)
      setError(errorMessage(e) || t("settings.failed"))
    } finally {
      if (alive.current) setSaving(false)
    }
  }

  const allow = async (): Promise<void> => {
    setAsking(true)
    setError(null)
    try {
      const got = parseStatus(await allowNotifications())
      if (alive.current) setStatus(got)
    } catch (e: unknown) {
      if (alive.current) setError(errorMessage(e))
    } finally {
      if (alive.current) setAsking(false)
    }
  }

  const openSettings = (): void => {
    openNotificationSettings().catch(() => {
      if (alive.current) setError(t("notifications.openFailed"))
    })
  }

  const remedy = status === null ? null : remedyFor(status.state)
  return (
    <section
      className="settings-dialog__section notifications"
      aria-labelledby="notifications-title"
    >
      <h3 id="notifications-title">{t("notifications.title")}</h3>
      <div className="notifications__status">
        <p className="action__hint" role="status">
          {status === null
            ? t("state.loading")
            : asking
              ? t("notifications.asking")
              : t(`notifications.state.${status.state}`)}
        </p>
        {status?.state === "unavailable" && status.reason !== null && (
          <p className="action__hint">{status.reason}</p>
        )}
        {remedy === "allow" && (
          <button
            type="button"
            className="btn btn--secondary"
            disabled={asking}
            onClick={() => {
              void allow()
            }}
          >
            {t("notifications.allow")}
          </button>
        )}
        {remedy === "openSettings" && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={openSettings}
          >
            {t("systemKeys.open")}
          </button>
        )}
      </div>
      <fieldset disabled={kinds === null || saving}>
        <legend>{t("notifications.kinds")}</legend>
        {NOTICE_KINDS.map((kind) => (
          <div key={kind} className="notifications__kind">
            <label className="check-field">
              <input
                type="checkbox"
                checked={kinds?.[kind] ?? DEFAULT_KINDS[kind]}
                aria-describedby={`notifications-hint-${kind}`}
                onChange={(e) => {
                  void toggle(kind, e.target.checked)
                }}
              />
              <span>{t(`notifications.kind.${kind}`)}</span>
            </label>
            <p id={`notifications-hint-${kind}`} className="action__hint">
              {t(`notifications.kindHint.${kind}`)}
            </p>
          </div>
        ))}
      </fieldset>
      {error !== null && (
        <p className="field__hint field__hint--error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
