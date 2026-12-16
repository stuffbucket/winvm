import "./preload"
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"

import { DEFAULTS } from "../src/config"

const CLI = resolve(import.meta.dir, "../../../apps/cli/src/winvm.ts")
const SCRATCH = "winvm-configjson-"
let home = ""

beforeEach(() => {
  home = mkdtempSync(resolve(tmpdir(), SCRATCH))
})

afterEach(() => {
  if (home.startsWith(resolve(tmpdir(), SCRATCH)))
    rmSync(home, { recursive: true, force: true })
})

function winvm(...argv: readonly string[]): {
  code: number
  stdout: string
  stderr: string
} {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("WINVM_")) env[k] = v
  const got = Bun.spawnSync([process.execPath, CLI, ...argv], {
    env: {
      ...env,
      WINVM_HOME: resolve(home, "state"),
      WINVM_NO_RECONCILE: "1",
      XDG_CONFIG_HOME: resolve(home, "config"),
    },
  })
  return {
    code: got.exitCode,
    stdout: got.stdout.toString(),
    stderr: got.stderr.toString(),
  }
}

function instance(name: string): void {
  const meta = resolve(home, "state", "instances", name, "instance.json")
  mkdirSync(dirname(meta), { recursive: true })
  writeFileSync(meta, JSON.stringify({ image: "win11-arm64" }))
}

describe("winvm config --json", () => {
  it("prints the instance's settings as one JSON object", () => {
    instance("t")
    const read = winvm("config", "-i", "t", "--json")
    expect(read.code).toBe(0)
    expect(JSON.parse(read.stdout)).toEqual(DEFAULTS)
  })

  it("prints the settings after a change, and keeps a refused one out", () => {
    instance("t")
    const set = winvm("config", "-i", "t", "autosave.keep=5", "--json")
    expect(set.code).toBe(0)
    expect(JSON.parse(set.stdout)).toMatchObject({ "autosave.keep": 5 })
    const refused = winvm("config", "-i", "t", "autosave.keep=0.5", "--json")
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain("::error::autosave.keep is a whole number")
    expect(refused.stdout).toBe("")
    const after = winvm("config", "-i", "t", "--json")
    expect(JSON.parse(after.stdout)).toMatchObject({ "autosave.keep": 5 })
  })

  it("refuses to read an instance that doesn't exist, with or without --json", () => {
    for (const argv of [
      ["config", "-i", "nope", "--json"],
      ["config", "-i", "nope"],
    ]) {
      const r = winvm(...argv)
      expect(r.code).toBe(1)
      expect(r.stderr).toContain('::error::no such instance "nope"')
      expect(r.stdout).toBe("")
    }
  })
})
