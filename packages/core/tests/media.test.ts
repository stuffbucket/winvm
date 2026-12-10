import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import {
  finishManagedWindowsIso,
  managedWindowsIsoPaths,
  promoteManagedWindowsIso,
  rememberWindowsIso,
  resolveWindowsIso,
  type WindowsIsoInspection,
} from "../src/media"
import { media } from "../src/paths"

let root = ""
let savedHome: string | undefined
let savedIso: string | undefined

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), "winvm-media-"))
  savedHome = process.env.WINVM_HOME
  savedIso = process.env.WINVM_ISO
  process.env.WINVM_HOME = root
  delete process.env.WINVM_ISO
  mkdirSync(resolve(root, "media"), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  if (savedHome === undefined) delete process.env.WINVM_HOME
  else process.env.WINVM_HOME = savedHome
  if (savedIso === undefined) delete process.env.WINVM_ISO
  else process.env.WINVM_ISO = savedIso
})

const valid: WindowsIsoInspection = {
  kind: "mounted",
  arm64: true,
  windows: true,
}

const writePartial = (text: string): void => {
  const paths = managedWindowsIsoPaths()
  writeFileSync(paths.partial, text)
}

describe("managed Windows media", () => {
  test("keeps owned downloads separate from the remembered source alias", () => {
    const paths = managedWindowsIsoPaths()
    expect(paths).toEqual({
      partial: resolve(root, "media/windows.partial.iso"),
      ready: resolve(root, "media/windows.iso"),
      lock: resolve(root, "media/windows.iso.download.lock"),
      log: resolve(root, "logs/windows-setup.log"),
    })
    expect(media.iso()).toBe(resolve(root, "media/windows-arm64.iso"))
  })

  test("validates before atomically replacing the ready ISO", () => {
    const paths = managedWindowsIsoPaths()
    writePartial("new ISO")
    writeFileSync(paths.ready, "old ISO")

    expect(finishManagedWindowsIso({ inspect: () => valid })).toEqual({
      kind: "ready",
      path: paths.ready,
    })
    expect(readFileSync(paths.ready, "utf8")).toBe("new ISO")
    expect(existsSync(paths.partial)).toBeFalse()
  })

  for (const [inspection, reason] of [
    [{ kind: "unreadable" }, "unreadable"],
    [{ kind: "mounted", arm64: false, windows: true }, "wrong-architecture"],
    [{ kind: "mounted", arm64: true, windows: false }, "not-windows"],
  ] as const) {
    test(`rejects ${reason} media without replacing a ready ISO`, () => {
      const paths = managedWindowsIsoPaths()
      writePartial("bad ISO")
      writeFileSync(paths.ready, "known good")

      const result = finishManagedWindowsIso({ inspect: () => inspection })
      expect(result.kind).toBe("failed")
      if (result.kind === "failed") expect(result.reason).toBe(reason)
      expect(readFileSync(paths.ready, "utf8")).toBe("known good")
      expect(existsSync(paths.partial)).toBeFalse()
    })
  }

  test("rejects a symlink before inspecting it", () => {
    const paths = managedWindowsIsoPaths()
    const external = resolve(root, "external.iso")
    writeFileSync(external, "external")
    symlinkSync(external, paths.partial)
    let inspected = false

    const result = promoteManagedWindowsIso({
      inspect: () => {
        inspected = true
        return valid
      },
    })
    expect(result.kind).toBe("failed")
    if (result.kind === "failed") expect(result.reason).toBe("not-regular")
    expect(inspected).toBeFalse()
    expect(readFileSync(external, "utf8")).toBe("external")
  })
})

describe("Windows ISO selection", () => {
  test("explicit and environment paths stay in place and take precedence", () => {
    const explicit = resolve(root, "explicit.iso")
    const environment = resolve(root, "environment.iso")
    writeFileSync(explicit, "explicit")
    writeFileSync(environment, "environment")
    process.env.WINVM_ISO = environment

    expect(resolveWindowsIso(explicit)).toBe(explicit)
    expect(resolveWindowsIso(undefined)).toBe(environment)
    expect(lstatSync(explicit).isFile()).toBeTrue()
    expect(lstatSync(environment).isFile()).toBeTrue()
  })

  test("uses a validated managed ISO when there is no remembered source", () => {
    const paths = managedWindowsIsoPaths()
    writeFileSync(paths.ready, "managed")
    expect(resolveWindowsIso(undefined)).toBe(paths.ready)
  })

  test("remembers a source with an atomically replaceable symlink", () => {
    const first = resolve(root, "first.iso")
    const second = resolve(root, "second.iso")
    writeFileSync(first, "first")
    writeFileSync(second, "second")

    rememberWindowsIso(first)
    expect(readlinkSync(media.iso())).toBe(first)
    rememberWindowsIso(second)
    expect(readlinkSync(media.iso())).toBe(second)
    expect(readFileSync(first, "utf8")).toBe("first")
    expect(readFileSync(second, "utf8")).toBe("second")
  })
})
