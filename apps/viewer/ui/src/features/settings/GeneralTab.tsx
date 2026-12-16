import type { JSX } from "react"

import type { SystemKeys } from "../../backend"
import { Button } from "../../components/Button"
import { SwitchRow } from "../../components/settings/SettingRows"
import {
  ProblemRow,
  SettingsGroup,
  SettingsPane,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import { t } from "../../i18n"
import type { SettingsView } from "./settings"

export function GeneralTab({
  viewer,
  systemKeys,
  onAllowSystemKeys,
}: {
  readonly viewer: SettingsView
  readonly systemKeys: SystemKeys | null
  readonly onAllowSystemKeys: () => void
}): JSX.Element {
  return (
    <SettingsPane title={t("settings.tab.general")}>
      <SettingsGroup label={t("settings.viewer")}>
        {viewer.problem !== null && (
          <ProblemRow problem={viewer.problem} onRetry={viewer.reload} />
        )}
        <SwitchRow
          label={t("settings.pauseOverlay")}
          value={viewer.settings?.["viewer.pauseOverlay"] ?? null}
          write={(on) => viewer.write("viewer.pauseOverlay", on)}
        />
      </SettingsGroup>
      {systemKeys !== null && (
        <SettingsGroup label={t("settings.keyboard")}>
          <SettingsRow
            label={t("settings.shortcuts")}
            hint={t(`systemKeys.status.${systemKeys}`)}
            control={
              systemKeys === "needsPermission" && (
                <Button
                  size="sm"
                  onClick={() => {
                    onAllowSystemKeys()
                  }}
                >
                  {t("systemKeys.open")}
                </Button>
              )
            }
          />
        </SettingsGroup>
      )}
    </SettingsPane>
  )
}
