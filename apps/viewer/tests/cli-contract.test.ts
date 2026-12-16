import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"

import { cliError } from "../ui/src/backend"
import { parseView } from "../ui/src/features/settings/agents"
import {
  parseSettings,
  settingArgs,
} from "../ui/src/features/settings/settings"
import { configArgs, parseConfig } from "../ui/src/features/settings/vmconfig"

const CLI = resolve(import.meta.dir, "..", "..", "cli", "src", "winvm.ts")
const SCRATCH = resolve(tmpdir(), "winvm-ui-contract-")
let home = ""

beforeEach(() => {
  home = mkdtempSync(SCRATCH)
})

afterEach(() => {
  if (home.startsWith(SCRATCH)) rmSync(home, { recursive: true, force: true })
})

function winvm(args: readonly string[]): {
  code: number
  stdout: string
  stderr: string
} {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("WINVM_")) env[k] = v
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: {
      ...env,
      WINVM_HOME: resolve(home, "state"),
      WINVM_NO_RECONCILE: "1",
      XDG_CONFIG_HOME: resolve(home, "config"),
    },
  })
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
}

function instance(name: string): void {
  const meta = resolve(home, "state", "instances", name, "instance.json")
  mkdirSync(dirname(meta), { recursive: true })
  writeFileSync(meta, JSON.stringify({ image: "win11-arm64" }))
}

describe("what Settings reads from the real winvm CLI", () => {
  it("reads a VM's settings, and a change, from winvm config --json", () => {
    instance("t")
    const read = winvm(configArgs("t"))
    expect(read.code).toBe(0)
    expect(parseConfig(read.stdout)?.["autosave.enabled"]).toBe(true)
    const set = winvm(configArgs("t", "autosave.keep=5"))
    expect(set.code).toBe(0)
    expect(parseConfig(set.stdout)?.["autosave.keep"]).toBe(5)
  })

  it("says plainly that a VM doesn't exist, instead of showing settings", () => {
    const read = winvm(configArgs("nope"))
    expect(read.code).not.toBe(0)
    expect(parseConfig(read.stdout)).toBeNull()
    expect(cliError(read)).toBe('no such instance "nope"')
  })

  it("reads and writes the viewer's own settings with winvm settings --json", () => {
    const read = winvm(["settings", "--json"])
    expect(read.code).toBe(0)
    expect(parseSettings(read.stdout)).not.toBeNull()
    const set = winvm(settingArgs("viewer.pauseOverlay", false))
    expect(set.code).toBe(0)
    expect(parseSettings(set.stdout)?.["viewer.pauseOverlay"]).toBe(false)
  })

  it("reads the access levels, the policy and what a change widens from winvm agents", () => {
    instance("t")
    const stored = parseView(winvm(["agents", "--policy"]).stdout)
    expect(stored?.levels).toEqual(["off", "observe", "interact", "full"])
    expect(stored?.vms.map((v) => v.name)).toEqual(["t"])
    const next = { winvm: { mcp: "observe" } }
    const checked = parseView(
      winvm(["agents", `--check=${JSON.stringify(next)}`]).stdout,
    )
    expect(checked?.widens).toEqual([
      { kind: "level", iface: "mcp", scope: null, from: "off", to: "observe" },
    ])
  })
})
