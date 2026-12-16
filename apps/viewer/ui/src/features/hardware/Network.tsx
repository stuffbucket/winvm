import { type JSX, useEffect, useRef, useState } from "react"

import { copyText } from "../../backend"
import { Icon } from "../../components/Icon"
import { OneLine } from "../../components/OneLine"
import {
  SettingsGroup,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import { COPIED_FEEDBACK_MS } from "../../constants"
import { t } from "../../i18n"
import { MachineInfoState } from "./Hardware"
import { endpoint, forwardKey, listenerKey, windowsAddress } from "./info"
import type { MachineInfoView } from "./useMachineInfo"

function CopyRow({
  label,
  value,
  copy,
}: {
  readonly label: string
  readonly value: string
  readonly copy?: string | undefined
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(timer.current)
    },
    [],
  )
  const text = copy ?? value
  const tip = copied ? t("network.copied") : t("network.copy", { value: text })
  const onCopy = (): void => {
    copyText(text)
      .then(() => {
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          setCopied(false)
        }, COPIED_FEEDBACK_MS)
      })
      .catch(() => undefined)
  }
  return (
    <SettingsRow
      label={label}
      control={
        <span className="settings-value copyable">
          <OneLine value={value} />
          <button
            type="button"
            className="btn btn--ghost btn--icon"
            aria-label={tip}
            title={tip}
            onClick={onCopy}
          >
            <Icon name={copied ? "check" : "copy"} />
          </button>
        </span>
      }
    />
  )
}

export function Network({
  view,
  label,
}: {
  readonly view: MachineInfoView
  readonly label?: string
}): JSX.Element {
  const info = view.info
  if (info === null)
    return (
      <SettingsGroup label={label}>
        <MachineInfoState view={view} />
      </SettingsGroup>
    )

  const n = info.network
  const mode = n.mode === "user" ? t("network.mode.user") : n.label
  const ports = [
    ...n.forwards.map((f) => ({
      key: `f${String(f.hostPort)}`,
      label: t(forwardKey(f.kind)),
      value: t("network.forwardValue", {
        from: endpoint(f.host, f.hostPort),
        to: f.guestPort,
      }),
      copy: endpoint(f.host, f.hostPort),
    })),
    ...n.listeners.map((l) => ({
      key: `l${String(l.port)}`,
      label: t(listenerKey(l.kind)),
      value: endpoint(l.host, l.port),
      copy: undefined,
    })),
  ]

  return (
    <>
      <SettingsGroup label={label} footer={<p>{t("settings.networkHint")}</p>}>
        <SettingsRow
          label={t("network.mode")}
          control={<span className="settings-value">{mode}</span>}
        />
        <CopyRow
          label={
            n.windows?.adapter == null
              ? t("network.windows")
              : t("network.windowsOn", { adapter: n.windows.adapter })
          }
          value={windowsAddress(info)}
        />
        <CopyRow label={t("network.gateway")} value={n.gateway} />
        <CopyRow label={t("network.dns")} value={n.dns} />
      </SettingsGroup>
      <SettingsGroup
        label={t("network.ports")}
        footer={<p>{t("network.reach", { gateway: n.gateway })}</p>}
      >
        {ports.length === 0 ? (
          <SettingsRow
            label={t(
              info.running ? "network.noPorts" : "network.portsWhenRunning",
            )}
          />
        ) : (
          ports.map((p) => (
            <CopyRow
              key={p.key}
              label={p.label}
              value={p.value}
              copy={p.copy}
            />
          ))
        )}
      </SettingsGroup>
    </>
  )
}
