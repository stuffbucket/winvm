import { type JSX, useEffect, useState } from "react"

import { errorMessage, homeDir, pickFolder } from "../../backend"
import { Button } from "../../components/Button"
import { ProblemNote, SaveStatus } from "../../components/settings/SaveStatus"
import { Segmented, Toggles } from "../../components/settings/Segmented"
import { Select } from "../../components/settings/Select"
import {
  ProblemRow,
  SettingsGroup,
  SettingsPane,
  SettingsRow,
} from "../../components/settings/SettingsLayout"
import {
  type Problem,
  type Save,
  useSave,
} from "../../components/settings/save"
import { t } from "../../i18n"
import { homePath } from "../sharedfolder/folder"
import {
  type AgentPolicy,
  type Agents,
  type AgentsView,
  addFolder,
  type Folder,
  folderRefusal,
  IFACES,
  type Iface,
  levelOf,
  OPS,
  type Op,
  ownLevel,
  removeFolder,
  type Scope,
  setLevel,
  setOps,
  type Widening,
} from "./agents"

const INHERIT = "\0inherit"

function levelName(level: string): string {
  if (level === "off") return t("agents.level.off")
  if (level === "observe") return t("agents.level.observe")
  if (level === "interact") return t("agents.level.interact")
  if (level === "full") return t("agents.level.full")
  return level
}

function levelHint(level: string): string | undefined {
  if (level === "off") return t("agents.levelHint.off")
  if (level === "observe") return t("agents.levelHint.observe")
  if (level === "interact") return t("agents.levelHint.interact")
  if (level === "full") return t("agents.levelHint.full")
  return undefined
}

const ifaceName = (iface: Iface): string =>
  iface === "mcp" ? t("agents.mcp") : t("agents.cua")

const opName = (op: Op): string =>
  op === "read" ? t("agents.read") : t("agents.write")

function describeOne(w: Widening): string {
  if (w.kind === "level") {
    const values = {
      level: levelName(w.to),
      iface: ifaceName(w.iface),
      vm: w.scope ?? "",
    }
    return w.scope === null
      ? t("agents.widen.levelAll", values)
      : t("agents.widen.level", values)
  }
  const values = { path: w.path, vm: w.scope ?? "" }
  if (w.op === "read")
    return w.scope === null
      ? t("agents.widen.read", values)
      : t("agents.widen.readVm", values)
  return w.scope === null
    ? t("agents.widen.write", values)
    : t("agents.widen.writeVm", values)
}

export const describeChange = (ws: readonly Widening[]): string =>
  ws.map(describeOne).join("; ")

interface Ctx {
  readonly agents: Agents
  readonly view: AgentsView
  readonly shown: AgentPolicy
}

function commit(
  c: Ctx,
  save: Save,
  next: (stored: AgentPolicy) => AgentPolicy,
  refused?: (why: string) => string,
): void {
  if (c.agents.pending !== null) return
  void save.run(
    (confirming) =>
      c.agents.apply(next(c.view.policy), describeChange, confirming, refused),
    t("agents.failed"),
  )
}

function LevelRow({ c, iface }: { c: Ctx; iface: Iface }): JSX.Element {
  const save = useSave()
  const level = levelOf(c.view, c.shown, iface, null)
  return (
    <SettingsRow
      label={ifaceName(iface)}
      hint={levelHint(level)}
      status={save.state}
      control={
        <Segmented
          value={level}
          choices={c.view.levels.map((l) => ({
            value: l,
            label: levelName(l),
            title: levelHint(l),
          }))}
          onValueChange={(l) => {
            commit(c, save, (p) => setLevel(p, null, iface, l))
          }}
        />
      }
    />
  )
}

function VmRow({ c, vm }: { c: Ctx; vm: string }): JSX.Element {
  const save = useSave()
  return (
    <SettingsRow
      label={vm}
      status={save.state}
      control={
        <span className="settings-pair">
          {IFACES.map((iface) => (
            <Select
              key={iface}
              prefix={ifaceName(iface)}
              label={t("agents.vmLevel", { vm, iface: ifaceName(iface) })}
              value={ownLevel(c.shown, iface, vm) ?? INHERIT}
              choices={[
                {
                  value: INHERIT,
                  label: t("agents.inherit", {
                    level: levelName(levelOf(c.view, c.shown, iface, null)),
                  }),
                },
                ...c.view.levels.map((l) => ({
                  value: l,
                  label: levelName(l),
                })),
              ]}
              onValueChange={(v) => {
                commit(c, save, (p) =>
                  setLevel(p, vm, iface, v === INHERIT ? undefined : v),
                )
              }}
            />
          ))}
        </span>
      }
    />
  )
}

function FolderRow({
  c,
  scope,
  folder,
}: {
  c: Ctx
  scope: Scope
  folder: Folder
}): JSX.Element {
  const save = useSave()
  return (
    <SettingsRow
      label={folder.path}
      mono
      hint={scope === null ? undefined : t("agents.onlyVm", { vm: scope })}
      status={save.state}
      control={
        <>
          <Toggles
            label={t("agents.folderOps", { path: folder.path })}
            values={folder.ops}
            choices={OPS.map((op) => ({ value: op, label: opName(op) }))}
            onValuesChange={(ops) => {
              commit(c, save, (p) =>
                setOps(
                  p,
                  scope,
                  folder.path,
                  OPS.filter((o) => ops.includes(o)),
                ),
              )
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("agents.removeFolder", { path: folder.path })}
            onClick={() => {
              commit(c, save, (p) => removeFolder(p, scope, folder.path))
            }}
          >
            {t("agents.remove")}
          </Button>
        </>
      }
    />
  )
}

function AddFolder({ c }: { c: Ctx }): JSX.Element {
  const save = useSave()
  const [home, setHome] = useState<string | null>(null)
  const [pickProblem, setPickProblem] = useState<Problem | null>(null)
  useEffect(() => {
    let gone = false
    homeDir().then(
      (h) => {
        if (!gone) setHome(h)
      },
      () => undefined,
    )
    return () => {
      gone = true
    }
  }, [])
  const add = async (): Promise<void> => {
    let picked: string | null
    setPickProblem(null)
    try {
      picked = await pickFolder(t("agents.pickTitle"), home ?? undefined)
    } catch (e: unknown) {
      setPickProblem({
        tone: "error",
        message: t("agents.pickFailed"),
        detail: errorMessage(e) || null,
      })
      return
    }
    if (picked === null) return
    const path = homePath(picked, home)
    if (c.view.policy.winvm.folders.some((f) => f.path === path)) return
    commit(
      c,
      save,
      (p) => addFolder(p, null, path),
      (why) =>
        t("agents.folderRefused", { path, why: folderRefusal(why, path) }),
    )
  }
  return (
    <div className="settings-add">
      <div className="settings-add__line">
        <Button
          size="sm"
          onClick={() => {
            void add()
          }}
        >
          {t("agents.addFolder")}
        </Button>
        <SaveStatus state={save.state} />
      </div>
      {save.state.kind === "failed" && (
        <ProblemNote problem={save.state.problem} />
      )}
      {pickProblem !== null && <ProblemNote problem={pickProblem} />}
    </div>
  )
}

function Unreadable({ agents }: { agents: Agents }): JSX.Element | null {
  const save = useSave()
  const error = agents.view?.error ?? null
  if (error === null) return null
  return (
    <ProblemRow
      problem={
        save.state.kind === "failed"
          ? save.state.problem
          : { tone: "error", message: t("agents.invalid"), detail: error }
      }
      onRetry={agents.reload}
      action={
        <Button
          size="sm"
          onClick={() => {
            void save.run(() => agents.reset(), t("agents.failed"))
          }}
        >
          {t("agents.reset")}
        </Button>
      }
    />
  )
}

export function AgentsTab({
  agents,
}: {
  readonly agents: Agents
}): JSX.Element {
  const view = agents.view
  if (view === null)
    return (
      <SettingsPane title={t("settings.tab.agents")} hint={t("agents.intro")}>
        <SettingsGroup label={t("agents.everyVm")}>
          {agents.problem === null ? (
            <SettingsRow label={t("state.loading")} />
          ) : (
            <ProblemRow problem={agents.problem} onRetry={agents.reload} />
          )}
        </SettingsGroup>
      </SettingsPane>
    )
  const c: Ctx = { agents, view, shown: agents.pending ?? view.policy }
  const scoped = Object.entries(c.shown.instances).flatMap(([vm, l]) =>
    l.folders.map((f) => ({ scope: vm, folder: f })),
  )
  const folders = [
    ...c.shown.winvm.folders.map((f) => ({ scope: null, folder: f })),
    ...scoped,
  ]
  return (
    <SettingsPane title={t("settings.tab.agents")} hint={t("agents.intro")}>
      <SettingsGroup label={t("agents.everyVm")}>
        <Unreadable agents={agents} />
        {IFACES.map((iface) => (
          <LevelRow key={iface} c={c} iface={iface} />
        ))}
      </SettingsGroup>
      {view.vms.length > 0 && (
        <SettingsGroup label={t("agents.eachVm")} hint={t("agents.eachVmHint")}>
          {view.vms.map((vm) => (
            <VmRow key={vm.name} c={c} vm={vm.name} />
          ))}
        </SettingsGroup>
      )}
      {view.vms.length > 0 && (
        <SettingsGroup
          label={t("agents.transfer")}
          hint={t("agents.transferHint")}
        >
          {view.vms.map((vm) => (
            <SettingsRow
              key={vm.name}
              label={vm.transfer}
              mono
              hint={t("agents.transferOps", { vm: vm.name })}
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup
        label={t("agents.folders")}
        hint={t("agents.foldersHint")}
        footer={
          <>
            <AddFolder c={c} />
            <p>{t("agents.protectedHint")}</p>
            <p>{t("agents.deniedHint")}</p>
          </>
        }
      >
        {folders.length === 0 ? (
          <SettingsRow label={t("agents.noFolders")} />
        ) : (
          folders.map((f) => (
            <FolderRow
              key={`${f.scope ?? ""}\0${f.folder.path}`}
              c={c}
              scope={f.scope}
              folder={f.folder}
            />
          ))
        )}
      </SettingsGroup>
    </SettingsPane>
  )
}
