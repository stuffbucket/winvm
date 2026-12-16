import type { Meta, StoryObj } from "@storybook/react-vite"
import type { JSX, ReactNode } from "react"
import { userEvent, within } from "storybook/test"

import { winvm } from "../../../../apps/viewer/ui/src/backend"
import { Button } from "../../../../apps/viewer/ui/src/components/Button"
import {
  Segmented,
  Toggles,
} from "../../../../apps/viewer/ui/src/components/settings/Segmented"
import { Select } from "../../../../apps/viewer/ui/src/components/settings/Select"
import {
  NumberRow,
  SwitchRow,
} from "../../../../apps/viewer/ui/src/components/settings/SettingRows"
import {
  SettingsGroup,
  SettingsPane,
  SettingsRow,
} from "../../../../apps/viewer/ui/src/components/settings/SettingsLayout"
import { Switch } from "../../../../apps/viewer/ui/src/components/settings/Switch"
import {
  cliFailure,
  type Problem,
  type SaveState,
} from "../../../../apps/viewer/ui/src/components/settings/save"
import {
  type AgentsView,
  parseView,
} from "../../../../apps/viewer/ui/src/features/settings/agents"
import { t } from "../../../../apps/viewer/ui/src/i18n"

const ignore = (): void => undefined
const stored = (): Promise<void> => Promise.resolve()
const REFUSED = { winvm: { folders: [{ path: "~/.ssh", ops: ["read"] }] } }

interface Loaded {
  readonly view: AgentsView
  readonly refused: Problem
}

const meta = {
  title: "Components/Settings",
  decorators: [
    (Story) => (
      <div className="sb-settings">
        <Story />
      </div>
    ),
  ],
  loaders: [
    async (): Promise<Loaded> => {
      const view = parseView((await winvm("agents", "--policy")).stdout)
      if (view === null) throw new Error("the render fake gave no agents view")
      const out = await winvm("agents", `--check=${JSON.stringify(REFUSED)}`)
      return { view, refused: cliFailure(t("agents.failed"), out).problem }
    },
  ],
} satisfies Meta

export default meta

type Story = StoryObj

function story(name: string, show: (l: Loaded) => ReactNode): Story {
  return {
    name,
    render: (_args, { loaded }) => <>{show(loaded as Loaded)}</>,
  }
}

const level = (l: string): string => t(`agents.level.${l}`)
const levelHint = (l: string): string => t(`agents.levelHint.${l}`)

function Levels({
  view,
  value,
  label,
  status,
}: {
  readonly view: AgentsView
  readonly value: string
  readonly label: string
  readonly status?: SaveState
}): JSX.Element {
  return (
    <SettingsRow
      label={label}
      hint={levelHint(value)}
      {...(status === undefined ? {} : { status })}
      control={
        <Segmented
          value={value}
          choices={view.levels.map((l) => ({
            value: l,
            label: level(l),
            title: levelHint(l),
          }))}
          onValueChange={ignore}
        />
      }
    />
  )
}

function VmLevels({
  view,
  mcp,
  cua,
}: {
  readonly view: AgentsView
  readonly mcp: string
  readonly cua: string
}): JSX.Element {
  const vm = view.vms[0]?.name ?? ""
  return (
    <SettingsRow
      label={vm}
      control={
        <span className="settings-pair">
          {[
            { iface: t("agents.mcp"), inherited: mcp },
            { iface: t("agents.cua"), inherited: cua },
          ].map(({ iface, inherited }) => (
            <Select
              key={iface}
              prefix={iface}
              label={t("agents.vmLevel", { vm, iface })}
              value="inherit"
              choices={[
                {
                  value: "inherit",
                  label: t("agents.inherit", { level: level(inherited) }),
                },
                ...view.levels.map((l) => ({ value: l, label: level(l) })),
              ]}
              onValueChange={ignore}
            />
          ))}
        </span>
      }
    />
  )
}

export const SwitchWithHint = story("Switch row with a hint", () => (
  <SettingsGroup label={t("settings.saves")}>
    <SwitchRow
      label={t("settings.watch")}
      hint={t("settings.idleHint")}
      value
      write={stored}
    />
    <SwitchRow label={t("settings.autosave")} value={false} write={stored} />
    <SwitchRow label={t("settings.stow")} value disabled write={stored} />
  </SettingsGroup>
))

export const SaveStates = story("Each save state", ({ view, refused }) => (
  <SettingsGroup label={t("agents.everyVm")}>
    <SettingsRow
      label={t("settings.autosave")}
      status={{ kind: "saving" }}
      control={<Switch checked onCheckedChange={ignore} />}
    />
    <Levels
      view={view}
      label={t("agents.mcp")}
      value="interact"
      status={{ kind: "confirming" }}
    />
    <SettingsRow
      label={t("settings.keepAwake")}
      status={{ kind: "saved" }}
      control={<Switch checked onCheckedChange={ignore} />}
    />
    <Levels
      view={view}
      label={t("agents.cua")}
      value="off"
      status={{ kind: "failed", problem: refused }}
    />
  </SettingsGroup>
))

export const FailedDetails: Story = {
  ...story("Failed, details open", ({ view, refused }) => (
    <SettingsGroup label={t("agents.everyVm")}>
      <Levels
        view={view}
        label={t("agents.cua")}
        value="off"
        status={{ kind: "failed", problem: refused }}
      />
    </SettingsGroup>
  )),
  play: async ({ canvasElement }) => {
    const summary = within(canvasElement).getByText(t("settings.details"))
    await userEvent.click(summary)
    summary.blur()
  },
}

export const TouchIdCancelled = story("Touch ID cancelled", ({ view }) => (
  <SettingsGroup label={t("agents.everyVm")}>
    <Levels
      view={view}
      label={t("agents.mcp")}
      value="observe"
      status={{
        kind: "failed",
        problem: {
          tone: "notice",
          message: t("agents.cancelled"),
          detail: null,
        },
      }}
    />
    <Levels view={view} label={t("agents.cua")} value="off" />
  </SettingsGroup>
))

export const AccessLevels = story("Access levels", ({ view }) => (
  <SettingsGroup label={t("agents.everyVm")}>
    {view.levels.map((l) => (
      <Levels key={l} view={view} label={t("agents.mcp")} value={l} />
    ))}
  </SettingsGroup>
))

export const ReadWrite = story("Read and write", ({ view }) => {
  const path = view.vms[0]?.transfer ?? ""
  return (
    <SettingsGroup label={t("agents.folders")}>
      {[["read", "write"], ["read"], []].map((ops) => (
        <SettingsRow
          key={ops.join()}
          label={path}
          mono
          control={
            <>
              <Toggles
                label={t("agents.folderOps", { path })}
                values={ops}
                choices={[
                  { value: "read", label: t("agents.read") },
                  { value: "write", label: t("agents.write") },
                ]}
                onValuesChange={ignore}
              />
              <Button variant="ghost" size="sm">
                {t("agents.remove")}
              </Button>
            </>
          }
        />
      ))}
    </SettingsGroup>
  )
})

export const ClosedSelect = story("Select, closed", ({ view }) => (
  <SettingsGroup label={t("agents.eachVm")} hint={t("agents.eachVmHint")}>
    <VmLevels view={view} mcp="off" cua="off" />
  </SettingsGroup>
))

export const NumberInput = story("Number row", () => (
  <SettingsGroup label={t("settings.saves")}>
    <NumberRow
      label={t("settings.autosaveAfter")}
      value={10}
      min={1}
      write={stored}
    />
    <NumberRow
      label={t("settings.keep")}
      hint={t("settings.retentionHint")}
      value={3}
      min={1}
      write={stored}
    />
  </SettingsGroup>
))

export const GroupWithFooter = story("Group with a footer", () => (
  <SettingsGroup
    label={t("agents.folders")}
    hint={t("agents.foldersHint")}
    footer={
      <>
        <div className="settings-add">
          <Button size="sm">{t("agents.addFolder")}</Button>
        </div>
        <p>{t("agents.protectedHint")}</p>
        <p>{t("agents.deniedHint")}</p>
      </>
    }
  >
    <SettingsRow label={t("agents.noFolders")} />
  </SettingsGroup>
))

export const Pane = story("Pane with two groups", ({ view }) => (
  <SettingsPane title={t("settings.tab.agents")} hint={t("agents.intro")}>
    <SettingsGroup label={t("agents.everyVm")}>
      <Levels view={view} label={t("agents.mcp")} value="observe" />
      <Levels view={view} label={t("agents.cua")} value="off" />
    </SettingsGroup>
    <SettingsGroup label={t("agents.eachVm")} hint={t("agents.eachVmHint")}>
      <VmLevels view={view} mcp="observe" cua="off" />
    </SettingsGroup>
  </SettingsPane>
))
