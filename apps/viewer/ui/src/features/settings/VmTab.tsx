import type { JSX } from "react"
import { Select } from "../../components/settings/Select"
import { NumberRow, SwitchRow } from "../../components/settings/SettingRows"
import {
  ProblemRow,
  SettingsGroup,
  SettingsPane,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import { t } from "../../i18n"
import { Hardware } from "../hardware/Hardware"
import { Network } from "../hardware/Network"
import type { MachineInfoView } from "../hardware/useMachineInfo"
import type { VmConfig, VmConfigView } from "./vmconfig"

const flag = (c: VmConfig | null, key: string): boolean | null => {
  const v = c?.[key]
  return typeof v === "boolean" ? v : null
}

const amount = (c: VmConfig | null, key: string): number | null => {
  const v = c?.[key]
  return typeof v === "number" ? v : null
}

function SavesAndPower({ vm }: { readonly vm: VmConfigView }): JSX.Element {
  const c = vm.config
  const watching = flag(c, "watch.enabled") === true
  const autosave = flag(c, "autosave.enabled") === true
  const stow = flag(c, "stow.enabled") === true
  return (
    <SettingsGroup
      label={t("settings.saves")}
      footer={<p>{t("settings.sleepHint")}</p>}
    >
      {vm.problem !== null && (
        <ProblemRow problem={vm.problem} onRetry={vm.reload} />
      )}
      <SwitchRow
        label={t("settings.watch")}
        hint={t("settings.idleHint")}
        value={flag(c, "watch.enabled")}
        write={(on) => vm.set("watch.enabled", on)}
      />
      <SwitchRow
        label={t("settings.autosave")}
        disabled={!watching}
        value={flag(c, "autosave.enabled")}
        write={(on) => vm.set("autosave.enabled", on)}
      />
      <NumberRow
        label={t("settings.autosaveAfter")}
        disabled={!watching || !autosave}
        value={amount(c, "autosave.idleMinutes")}
        min={1}
        write={(n) => vm.set("autosave.idleMinutes", n)}
      />
      <NumberRow
        label={t("settings.keep")}
        hint={t("settings.retentionHint")}
        disabled={!watching || !autosave}
        value={amount(c, "autosave.keep")}
        min={1}
        write={(n) => vm.set("autosave.keep", n)}
      />
      <SwitchRow
        label={t("settings.stow")}
        disabled={!watching}
        value={flag(c, "stow.enabled")}
        write={(on) => vm.set("stow.enabled", on)}
      />
      <NumberRow
        label={t("settings.stowAfter")}
        disabled={!watching || !stow}
        value={amount(c, "stow.idleMinutes")}
        min={1}
        write={(n) => vm.set("stow.idleMinutes", n)}
      />
      <SwitchRow
        label={t("settings.keepAwake")}
        hint={t("settings.awakeHint")}
        value={flag(c, "power.keepAwake")}
        write={(on) => vm.set("power.keepAwake", on)}
      />
    </SettingsGroup>
  )
}

export function VmTab({
  names,
  selected,
  onSelect,
  vm,
  machineInfo,
}: {
  readonly names: readonly string[]
  readonly selected: string | null
  readonly onSelect: (name: string) => void
  readonly vm: VmConfigView
  readonly machineInfo: MachineInfoView
}): JSX.Element {
  if (selected === null)
    return (
      <SettingsPane title={t("settings.tab.vm")}>
        <div className="settings-empty">
          <p className="settings-empty__title">{t("settings.noVms")}</p>
          <p className="settings-empty__hint">{t("settings.noVmsHint")}</p>
        </div>
      </SettingsPane>
    )
  return (
    <SettingsPane title={t("settings.tab.vm")}>
      <SettingsGroup label={t("settings.vm")}>
        <SettingsRow
          label={t("settings.vmPick")}
          control={
            <Select
              value={selected}
              choices={names.map((n) => ({ value: n, label: n }))}
              onValueChange={onSelect}
            />
          }
        />
      </SettingsGroup>
      <SavesAndPower key={selected} vm={vm} />
      <Hardware
        key={`hw-${selected}`}
        label={t("settings.hardware")}
        view={machineInfo}
      />
      <Network label={t("settings.network")} view={machineInfo} />
      <SettingsGroup
        label={t("settings.devices")}
        hint={t("settings.devicesHint")}
      />
    </SettingsPane>
  )
}
