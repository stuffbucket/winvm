import {
  agentsView,
  type Policy,
  parsePolicy,
  widenings,
} from "@winvm/core/agentpolicy"
import { DEFAULTS, parseAssignment } from "@winvm/core/config"
import { SETTING_DEFAULTS } from "@winvm/core/settings"

import { rejectLikeTauri } from "./reject-like-tauri"

export const HOME = "/Users/settings-test"
const env = { HOME }

export type TouchId = "allow" | "cancel" | "fail" | "hold"

interface Output {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

const ok = (v: unknown): Output => ({
  code: 0,
  stdout: JSON.stringify(v),
  stderr: "",
})
const refused = (why: string): Output => ({
  code: 1,
  stdout: "",
  stderr: `::error::${why}\n`,
})

export class FakeSettings {
  vms: string[]
  settings: Record<string, boolean> = { ...SETTING_DEFAULTS }
  config: Record<string, Record<string, unknown>> = {}
  agents: unknown = null
  touchId: TouchId = "allow"
  failWrites = false
  failReads = false
  picked: string | null = null
  notify = "allowed"
  allows = 0
  opened = 0
  readonly calls: string[][] = []
  readonly applies: { agents: unknown; change: string | null }[] = []
  private held: (() => void) | null = null

  constructor(vms: readonly string[]) {
    this.vms = [...vms]
  }

  private notifyStatus(): unknown {
    return {
      state: this.notify,
      reason:
        this.notify === "unavailable"
          ? "TEST: not running from an app bundle"
          : null,
    }
  }

  release(): void {
    this.held?.()
    this.held = null
  }

  writes(verb: string): string[][] {
    return this.calls.filter(
      (a) => a[0] === verb && a.some((x) => x.includes("=")),
    )
  }

  private stored(): Policy {
    const p = parsePolicy(this.agents, env)
    return typeof p === "string" ? { winvm: { folders: [] }, instances: {} } : p
  }

  winvm(args: readonly string[]): Output {
    this.calls.push([...args])
    const [verb, ...rest] = args
    const sets = rest.filter((a) => a.includes("=") && !a.startsWith("--"))
    if (verb === "settings") {
      if (this.failReads && sets.length === 0)
        return refused("settings.json can't be read")
      if (sets.length > 0 && this.failWrites)
        return refused("settings.json is read-only")
      for (const s of sets) {
        const [k, v] = s.split("=")
        this.settings[k ?? ""] = v === "true"
      }
      return ok(this.settings)
    }
    if (verb === "config") {
      const name = rest[rest.indexOf("-i") + 1] ?? ""
      if (!this.vms.includes(name)) return refused(`no such instance "${name}"`)
      if (sets.length > 0 && this.failWrites)
        return refused("config.json is read-only")
      const mine = this.config[name] ?? {}
      try {
        for (const s of sets) {
          const [k, v] = parseAssignment(s)
          mine[k] = v
        }
      } catch (e: unknown) {
        return refused(e instanceof Error ? e.message : String(e))
      }
      this.config[name] = mine
      return ok({ ...DEFAULTS, ...mine })
    }
    if (verb === "agents") {
      const check = rest.find((a) => a.startsWith("--check="))
      const raw =
        check === undefined
          ? this.agents
          : (JSON.parse(check.slice("--check=".length)) as unknown)
      const proposed = parsePolicy(raw, env)
      const storedRaw = parsePolicy(this.agents, env)
      const error =
        typeof storedRaw === "string"
          ? `settings.json: ${storedRaw}; every agent is off until it's fixed`
          : null
      if (typeof proposed === "string") {
        if (check !== undefined) return refused(proposed)
        return ok(
          agentsView(
            { policy: this.stored(), error },
            { winvm: { folders: [] }, instances: {} },
            this.vms,
          ),
        )
      }
      return ok(
        agentsView({ policy: this.stored(), error }, proposed, this.vms),
      )
    }
    if (verb === "info")
      return ok({
        name: rest[rest.indexOf("-i") + 1],
        running: false,
        hardware: {
          running: null,
          next: { cpus: 4, memoryMiB: 8192 },
          limits: {
            cpus: { min: 2, max: 12 },
            memoryMiB: { min: 4096, max: 32768, step: 1024 },
          },
          diskBytes: null,
        },
        network: {
          mode: "user",
          label: "Shared NAT",
          guest: "10.0.2.15",
          gateway: "10.0.2.2",
          dns: "10.0.2.3",
          windows: null,
          forwards: [],
          listeners: [],
        },
      })
    return refused(`the settings fake doesn't run ${verb ?? ""}`)
  }

  private async apply(agents: unknown, change: string | null): Promise<null> {
    this.applies.push({ agents, change })
    const next = parsePolicy(agents, env)
    if (typeof next === "string")
      return rejectLikeTauri({ kind: "refused", message: next })
    if (change === null) {
      if (widenings(this.stored(), next).length > 0)
        return rejectLikeTauri({
          kind: "refused",
          message: "allowing agents more needs you to confirm it's you",
        })
    } else if (this.touchId === "hold") {
      await new Promise<void>((r) => {
        this.held = r
      })
    } else if (this.touchId === "cancel") {
      return rejectLikeTauri({ kind: "cancelled", message: "you cancelled" })
    } else if (this.touchId === "fail") {
      return rejectLikeTauri({
        kind: "unconfirmed",
        message: "Biometry is locked out.",
      })
    }
    this.agents = agents
    return null
  }

  install(): void {
    const invoke = (cmd: string, a: Record<string, unknown> = {}) => {
      if (cmd === "winvm")
        return Promise.resolve(
          this.winvm((a.args as string[] | undefined) ?? []),
        )
      if (cmd === "agents_apply")
        return this.apply(a.agents, (a.change as string | null) ?? null)
      if (cmd === "home_dir") return Promise.resolve(HOME)
      if (cmd === "plugin:dialog|open") return Promise.resolve(this.picked)
      if (cmd === "notifications_status")
        return Promise.resolve(this.notifyStatus())
      if (cmd === "notifications_allow") {
        this.allows += 1
        this.notify = "allowed"
        return Promise.resolve(this.notifyStatus())
      }
      if (cmd === "notifications_open_settings") {
        this.opened += 1
        return Promise.resolve(null)
      }
      return rejectLikeTauri(`the settings fake has no ${cmd}`)
    }
    Object.assign(window, {
      __TAURI__: {
        core: { invoke },
        event: { listen: () => Promise.resolve(() => undefined) },
      },
    })
  }
}
