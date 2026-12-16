import { type JSX, useCallback, useEffect, useRef, useState } from "react"

import {
  allowNotifications,
  errorMessage,
  notificationsStatus,
  onNotificationsChanged,
  openNotificationSettings,
} from "../../backend"
import { Button } from "../../components/Button"
import { SwitchRow } from "../../components/settings/SettingRows"
import {
  ProblemRow,
  SettingsGroup,
  SettingsPane,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import type { Problem } from "../../components/settings/save"
import { t } from "../../i18n"
import {
  NOTICE_KINDS,
  type NotificationStatus,
  parseStatus,
  remedyFor,
  UNKNOWN_STATUS,
} from "./notify"
import type { SettingsView } from "./settings"

export function NotificationsTab({
  viewer,
}: {
  readonly viewer: SettingsView
}): JSX.Element {
  const alive = useRef(true)
  const [status, setStatus] = useState<NotificationStatus | null>(null)
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)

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

  const allow = async (): Promise<void> => {
    setAsking(true)
    setProblem(null)
    try {
      const got = parseStatus(await allowNotifications())
      if (alive.current) setStatus(got)
    } catch (e: unknown) {
      if (alive.current)
        setProblem({
          tone: "error",
          message: t("notifications.askFailed"),
          detail: errorMessage(e) || null,
        })
    } finally {
      if (alive.current) setAsking(false)
    }
  }

  const openSettings = (): void => {
    setProblem(null)
    openNotificationSettings().catch((e: unknown) => {
      if (alive.current)
        setProblem({
          tone: "error",
          message: t("notifications.openFailed"),
          detail: errorMessage(e) || null,
        })
    })
  }

  const remedy = status === null ? null : remedyFor(status.state)
  const said =
    status === null
      ? t("state.loading")
      : asking
        ? t("notifications.asking")
        : t(`notifications.state.${status.state}`)
  return (
    <SettingsPane title={t("settings.tab.notifications")}>
      <SettingsGroup label={t("notifications.permission")}>
        <SettingsRow
          label={t("notifications.fromWinvm")}
          hint={
            <span role="status">
              {said}
              {status?.state === "unavailable" && status.reason !== null && (
                <> {status.reason}</>
              )}
            </span>
          }
          control={
            remedy === "allow" ? (
              <Button
                size="sm"
                disabled={asking}
                onClick={() => {
                  void allow()
                }}
              >
                {t("notifications.allow")}
              </Button>
            ) : remedy === "openSettings" ? (
              <Button size="sm" onClick={openSettings}>
                {t("notifications.openSettings")}
              </Button>
            ) : undefined
          }
        />
        {problem !== null && <ProblemRow problem={problem} />}
      </SettingsGroup>
      <SettingsGroup label={t("notifications.kinds")}>
        {viewer.problem !== null && (
          <ProblemRow problem={viewer.problem} onRetry={viewer.reload} />
        )}
        {NOTICE_KINDS.map((kind) => (
          <SwitchRow
            key={kind}
            label={t(`notifications.kind.${kind}`)}
            hint={t(`notifications.kindHint.${kind}`)}
            value={viewer.settings?.[`notifications.${kind}`] ?? null}
            write={(on) => viewer.write(`notifications.${kind}`, on)}
          />
        ))}
      </SettingsGroup>
    </SettingsPane>
  )
}
