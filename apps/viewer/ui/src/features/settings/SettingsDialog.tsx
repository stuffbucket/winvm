import { Tabs } from "@base-ui/react/tabs"
import { type JSX, useEffect, useRef, useState } from "react"

import type { SystemKeys } from "../../backend"
import { Button } from "../../components/Button"
import { PopupHost } from "../../components/settings/Select"
import { t } from "../../i18n"
import type { Phase } from "../../model"
import { useMachineInfo } from "../hardware/useMachineInfo"
import { AgentsTab } from "./AgentsTab"
import { useAgents } from "./agents"
import { GeneralTab } from "./GeneralTab"
import { NotificationsTab } from "./NotificationsTab"
import { SETTINGS_TABS, type SettingsTab } from "./notify"
import type { SettingsView } from "./settings"
import { VmTab } from "./VmTab"
import { useVmConfig } from "./vmconfig"

interface Props {
  readonly instance: string | null
  readonly names: readonly string[]
  readonly phase: Phase | null
  readonly guestReady: boolean
  readonly viewer: SettingsView
  readonly systemKeys: SystemKeys | null
  readonly onAllowSystemKeys: () => void
  readonly focus?: SettingsTab | null
  readonly onClose: () => void
}

const isTab = (v: unknown): v is SettingsTab =>
  (SETTINGS_TABS as readonly unknown[]).includes(v)

function tabName(tab: SettingsTab): string {
  if (tab === "general") return t("settings.tab.general")
  if (tab === "notifications") return t("settings.tab.notifications")
  if (tab === "agents") return t("settings.tab.agents")
  return t("settings.tab.vm")
}

export function SettingsDialog(p: Props): JSX.Element {
  const dialog = useRef<HTMLDialogElement | null>(null)
  const body = useRef<HTMLDivElement | null>(null)
  const [host, setHost] = useState<HTMLDialogElement | null>(null)
  const fromVm = p.instance !== null && p.names.includes(p.instance)
  const [tab, setTab] = useState<SettingsTab>(
    p.focus ?? (fromVm ? "vm" : "general"),
  )
  const [picked, setPicked] = useState<string | null>(
    fromVm ? p.instance : null,
  )
  const selected =
    picked !== null && p.names.includes(picked) ? picked : (p.names[0] ?? null)
  const live = selected !== null && selected === p.instance
  const machineInfo = useMachineInfo(
    selected,
    live ? p.phase : null,
    live && p.guestReady,
    tab === "vm",
  )
  const vm = useVmConfig(selected)
  const agents = useAgents()

  const show = (next: SettingsTab): void => {
    setTab(next)
    body.current?.scrollTo({ top: 0 })
  }

  useEffect(() => {
    const d = dialog.current
    d?.showModal()
    d?.querySelector<HTMLElement>("#settings-title")?.focus()
    setHost(d)
  }, [])
  useEffect(() => {
    if (p.focus === undefined || p.focus === null) return
    setTab(p.focus)
    body.current?.scrollTo({ top: 0 })
  }, [p.focus])

  const close = (): void => {
    if (!machineInfo.working) p.onClose()
  }
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <PopupHost.Provider value={host}>
        <Tabs.Root
          className="settings-dialog__panel"
          value={tab}
          onValueChange={(v) => {
            if (isTab(v)) show(v)
          }}
        >
          <header className="settings-dialog__header">
            <h2
              id="settings-title"
              className="confirm-dialog__title settings-dialog__title"
              tabIndex={-1}
            >
              {t("settings.title")}
            </h2>
            <Tabs.List className="settings-tabs">
              {SETTINGS_TABS.map((id) => (
                <Tabs.Tab key={id} value={id} className="settings-tabs__tab">
                  {tabName(id)}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </header>
          <div ref={body} className="settings-dialog__body">
            <Tabs.Panel value="general" className="settings-dialog__tab">
              <GeneralTab
                viewer={p.viewer}
                systemKeys={p.systemKeys}
                onAllowSystemKeys={p.onAllowSystemKeys}
              />
            </Tabs.Panel>
            <Tabs.Panel value="notifications" className="settings-dialog__tab">
              <NotificationsTab viewer={p.viewer} />
            </Tabs.Panel>
            <Tabs.Panel value="agents" className="settings-dialog__tab">
              <AgentsTab agents={agents} />
            </Tabs.Panel>
            <Tabs.Panel value="vm" className="settings-dialog__tab">
              <VmTab
                names={p.names}
                selected={selected}
                onSelect={setPicked}
                vm={vm}
                machineInfo={machineInfo}
              />
            </Tabs.Panel>
          </div>
          <footer className="confirm-dialog__actions settings-dialog__actions">
            <Button
              variant="primary"
              disabled={machineInfo.working}
              onClick={close}
            >
              {t("settings.close")}
            </Button>
          </footer>
        </Tabs.Root>
      </PopupHost.Provider>
    </dialog>
  )
}
