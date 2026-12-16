import type { JSX } from "react"

import { NumberRow } from "../../components/settings/SettingRows"
import {
  ProblemRow,
  SettingsGroup,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import { t } from "../../i18n"
import { formatGB } from "../usage/usage"
import { formatMemory, fromGB, pendingRestart, toGB } from "./info"
import type { MachineInfoView } from "./useMachineInfo"

export function Hardware({
  view,
  label,
}: {
  readonly view: MachineInfoView
  readonly label?: string
}): JSX.Element {
  const info = view.info
  const running = info?.hardware.running ?? null
  const footer = (
    <>
      {info !== null && running !== null && pendingRestart(info) && (
        <p role="status">
          {t("hardware.pending", {
            cpus: running.cpus,
            memory: formatMemory(running.memoryMiB),
          })}
        </p>
      )}
      {info !== null && (
        <p>
          {t("hardware.limits", {
            cpus: info.hardware.limits.cpus.max,
            memory: formatMemory(info.hardware.limits.memoryMiB.max),
          })}
        </p>
      )}
      <p>{t("settings.hardwareHint")}</p>
    </>
  )
  return (
    <SettingsGroup label={label} footer={footer}>
      {info === null ? (
        <MachineInfoState view={view} />
      ) : (
        <>
          <NumberRow
            label={t("hardware.cpus")}
            value={info.hardware.next.cpus}
            min={info.hardware.limits.cpus.min}
            max={info.hardware.limits.cpus.max}
            write={(cpus) => view.setSize({ cpus })}
          />
          <NumberRow
            label={t("hardware.memory")}
            inputLabel={t("hardware.memoryGB")}
            value={toGB(info.hardware.next.memoryMiB)}
            min={toGB(info.hardware.limits.memoryMiB.min)}
            max={toGB(info.hardware.limits.memoryMiB.max)}
            step={toGB(info.hardware.limits.memoryMiB.step)}
            unit={t("hardware.gb")}
            write={(gb) => view.setSize({ memoryMiB: fromGB(gb) })}
          />
          {info.hardware.diskBytes !== null && (
            <SettingsRow
              label={t("hardware.disk")}
              control={
                <span className="settings-value">
                  {formatGB(info.hardware.diskBytes)}
                </span>
              }
            />
          )}
        </>
      )}
    </SettingsGroup>
  )
}

export function MachineInfoState({
  view,
}: {
  readonly view: MachineInfoView
}): JSX.Element {
  return view.error === null ? (
    <SettingsRow label={t("state.loading")} />
  ) : (
    <ProblemRow
      problem={{
        tone: "error",
        message: t("hardware.readError"),
        detail: view.error,
      }}
    />
  )
}
