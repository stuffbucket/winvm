import { type JSX, useEffect, useRef, useState } from "react"

import {
  agentsApply,
  errorMessage,
  homeDir,
  pickFolder,
  winvm,
} from "../../backend"
import { t } from "../../i18n"
import { cliError, homePath } from "../sharedfolder/folder"
import {
  type AgentPolicy,
  addFolder,
  agentsJson,
  type Folder,
  folderRefusal,
  IFACES,
  type Iface,
  LEVELS,
  type Level,
  levelOf,
  type Op,
  ownLevel,
  parseAgents,
  removeFolder,
  type Scope,
  setLevel,
  setOp,
  transferFolder,
  type Widening,
  widenings,
} from "./agents"

const LEVEL_NAME: Readonly<Record<Level, string>> = {
  off: "agents.level.off",
  observe: "agents.level.observe",
  interact: "agents.level.interact",
  full: "agents.level.full",
}

const LEVEL_HINT: Readonly<Record<Level, string>> = {
  off: "agents.levelHint.off",
  observe: "agents.levelHint.observe",
  interact: "agents.levelHint.interact",
  full: "agents.levelHint.full",
}

const IFACE_NAME: Readonly<Record<Iface, string>> = {
  mcp: "agents.mcp",
  cua: "agents.cua",
}

const OP_NAME: Readonly<Record<Op, string>> = {
  read: "agents.read",
  write: "agents.write",
}

const INHERIT = "inherit"

function describe(w: Widening): string {
  if (w.kind === "level")
    return t(
      w.scope === null ? "agents.widen.levelAll" : "agents.widen.level",
      {
        level: t(LEVEL_NAME[w.to]),
        iface: t(IFACE_NAME[w.iface]),
        vm: w.scope ?? "",
      },
    )
  const key =
    w.op === "read"
      ? w.scope === null
        ? "agents.widen.read"
        : "agents.widen.readVm"
      : w.scope === null
        ? "agents.widen.write"
        : "agents.widen.writeVm"
  return t(key, { path: w.path, vm: w.scope ?? "" })
}

export const confirmReason = (ws: readonly Widening[]): string | null =>
  ws.length === 0
    ? null
    : t("agents.reason", { change: ws.map(describe).join("; ") })

interface Props {
  readonly names: readonly string[]
}

export function AgentAccess(p: Props): JSX.Element {
  const [stored, setStored] = useState<AgentPolicy | null>(null)
  const [pending, setPending] = useState<AgentPolicy | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [home, setHome] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    homeDir().then(
      (h) => {
        if (alive.current) setHome(h)
      },
      () => undefined,
    )
    return () => {
      alive.current = false
    }
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is the count the Reload button raises to read agent access again
  useEffect(() => {
    const run = { gone: false }
    setStored(null)
    setLoadError(null)
    void (async () => {
      try {
        const raw = await winvm("settings", "--section", "agents")
        if (raw.code !== 0) throw new Error(cliError(raw))
        const checked = await winvm(
          "agents",
          `--check=${raw.stdout.trim() || "null"}`,
        )
        if (run.gone) return
        const policy = checked.code === 0 ? parseAgents(checked.stdout) : null
        if (policy === null)
          setLoadError(cliError(checked) || t("agents.readFailed"))
        else setStored(policy)
      } catch (e: unknown) {
        if (!run.gone) setLoadError(errorMessage(e) || t("agents.readFailed"))
      }
    })()
    return () => {
      run.gone = true
    }
  }, [reload])

  const apply = async (
    next: AgentPolicy,
    refused: (why: string) => string = (why) => why,
  ): Promise<void> => {
    if (stored === null || pending !== null) return
    const reason = confirmReason(widenings(stored, next))
    setPending(next)
    setError(null)
    setStatus(t(reason === null ? "agents.saving" : "agents.confirming"))
    try {
      const checked = await winvm(
        "agents",
        `--check=${JSON.stringify(agentsJson(next))}`,
      )
      if (checked.code !== 0)
        throw new Error(refused(cliError(checked) || t("agents.failed")))
      await agentsApply(JSON.parse(checked.stdout) as unknown, reason)
      if (!alive.current) return
      setStored(parseAgents(checked.stdout) ?? next)
      setStatus(t("agents.saved"))
    } catch (e: unknown) {
      if (!alive.current) return
      setError(errorMessage(e) || t("agents.failed"))
      setStatus(null)
    } finally {
      if (alive.current) setPending(null)
    }
  }

  const reset = async (): Promise<void> => {
    try {
      await agentsApply(null, null)
      if (alive.current) setReload((n) => n + 1)
    } catch (e: unknown) {
      if (alive.current) setLoadError(errorMessage(e))
    }
  }

  const shown = pending ?? stored
  const busy = pending !== null

  if (shown === null || stored === null)
    return (
      <section className="settings-dialog__section agents">
        <h3>{t("agents.title")}</h3>
        {loadError === null ? (
          <p>{t("state.loading")}</p>
        ) : (
          <div className="agents__problem" role="alert">
            <p>{t("agents.invalid", { error: loadError })}</p>
            <div className="agents__actions">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  setReload((n) => n + 1)
                }}
              >
                {t("settings.retry")}
              </button>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => {
                  void reset()
                }}
              >
                {t("agents.reset")}
              </button>
            </div>
          </div>
        )}
      </section>
    )

  const vms = [...new Set([...p.names, ...Object.keys(shown.instances)])]
  const levelSelect = (scope: Scope, iface: Iface): JSX.Element => {
    const own = ownLevel(shown, iface, scope)
    return (
      <select
        className="input"
        id={scope === null ? `agents-${iface}` : undefined}
        aria-label={
          scope === null
            ? undefined
            : t("agents.vmLevel", { vm: scope, iface: t(IFACE_NAME[iface]) })
        }
        value={scope === null ? levelOf(shown, iface, null) : (own ?? INHERIT)}
        onChange={(e) => {
          const v = e.target.value
          void apply(
            setLevel(
              stored,
              scope,
              iface,
              v === INHERIT ? undefined : (v as Level),
            ),
          )
        }}
      >
        {scope !== null && (
          <option value={INHERIT}>
            {t("agents.inherit", {
              level: t(LEVEL_NAME[levelOf(shown, iface, null)]),
            })}
          </option>
        )}
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {t(LEVEL_NAME[l])}
          </option>
        ))}
      </select>
    )
  }
  const folderRow = (scope: Scope, f: Folder): JSX.Element => (
    <li key={`${scope ?? ""}\0${f.path}`} className="agents__folder">
      <span className="agents__path">
        <span className="mono">{f.path}</span>
        {scope !== null && (
          <span className="action__hint">
            {t("agents.onlyVm", { vm: scope })}
          </span>
        )}
      </span>
      {(["read", "write"] as const).map((op) => (
        <label key={op} className="check-field">
          <input
            type="checkbox"
            checked={f.ops.includes(op)}
            onChange={(e) => {
              void apply(setOp(stored, scope, f.path, op, e.target.checked))
            }}
          />
          <span>{t(OP_NAME[op])}</span>
        </label>
      ))}
      <button
        type="button"
        className="btn btn--ghost"
        aria-label={t("agents.removeFolder", { path: f.path })}
        onClick={() => {
          void apply(removeFolder(stored, scope, f.path))
        }}
      >
        {t("agents.remove")}
      </button>
    </li>
  )
  const add = async (): Promise<void> => {
    let picked: string | null
    try {
      picked = await pickFolder(t("agents.pickTitle"), home ?? undefined)
    } catch (e: unknown) {
      setError(errorMessage(e))
      return
    }
    if (picked === null) return
    const path = homePath(picked, home)
    if (stored.winvm.folders.some((f) => f.path === path)) return
    await apply(addFolder(stored, null, path), (why) =>
      t("agents.folderRefused", { path, why: folderRefusal(why, path) }),
    )
  }
  const scoped = Object.entries(shown.instances).flatMap(([vm, l]) =>
    l.folders.map((f) => folderRow(vm, f)),
  )

  return (
    <section className="settings-dialog__section agents">
      <h3>{t("agents.title")}</h3>
      <p className="action__hint">{t("agents.intro")}</p>
      <fieldset className="agents__group" disabled={busy}>
        <legend>{t("agents.everyVm")}</legend>
        {IFACES.map((iface) => (
          <div key={iface} className="settings-dialog__number">
            <label htmlFor={`agents-${iface}`}>{t(IFACE_NAME[iface])}</label>
            {levelSelect(null, iface)}
          </div>
        ))}
        <dl className="agents__levels">
          {LEVELS.map((l) => (
            <div key={l}>
              <dt className="agents__level-name">{t(LEVEL_NAME[l])}</dt>
              <dd className="agents__level-hint">{t(LEVEL_HINT[l])}</dd>
            </div>
          ))}
        </dl>
      </fieldset>
      {vms.length > 0 && (
        <fieldset className="agents__group" disabled={busy}>
          <legend>{t("agents.eachVm")}</legend>
          <table className="agents__vms">
            <thead>
              <tr>
                <th scope="col">{t("agents.vm")}</th>
                {IFACES.map((iface) => (
                  <th key={iface} scope="col">
                    {t(IFACE_NAME[iface])}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vms.map((vm) => (
                <tr key={vm}>
                  <th scope="row">{vm}</th>
                  {IFACES.map((iface) => (
                    <td key={iface}>{levelSelect(vm, iface)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </fieldset>
      )}
      <fieldset className="agents__group" disabled={busy}>
        <legend>{t("agents.folders")}</legend>
        {vms.length > 0 && (
          <>
            <p className="action__hint">{t("agents.transferHint")}</p>
            <ul className="agents__list">
              {vms.map((vm) => (
                <li key={vm} className="agents__folder">
                  <span className="mono">{transferFolder(vm)}</span>
                  <span className="action__hint">
                    {t("agents.transferOps")}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="action__hint">{t("agents.extraHint")}</p>
        <ul className="agents__list">
          {shown.winvm.folders.length === 0 && scoped.length === 0 ? (
            <li className="action__hint">{t("agents.noFolders")}</li>
          ) : (
            [...shown.winvm.folders.map((f) => folderRow(null, f)), ...scoped]
          )}
        </ul>
        <div className="agents__actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              void add()
            }}
          >
            {t("agents.addFolder")}
          </button>
        </div>
        <p className="action__hint">{t("agents.protectedHint")}</p>
        <p className="action__hint">{t("agents.deniedHint")}</p>
      </fieldset>
      <p className="action__hint" role="status">
        {status ?? ""}
      </p>
      {error !== null && (
        <p className="field__hint field__hint--error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
