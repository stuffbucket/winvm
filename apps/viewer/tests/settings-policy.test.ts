import { describe, expect, test } from "bun:test"

import {
  parsePolicy,
  policyReadArgs,
  policyWriteArgs,
} from "../ui/src/features/settings/policy"
import { nativeMenuState } from "../ui/src/features/toolbar/nativeMenu"

const policy = {
  "autosave.enabled": true,
  "autosave.idleMinutes": 10,
  "autosave.keep": 3,
  "stow.enabled": true,
  "stow.idleMinutes": 60,
  "watch.enabled": true,
  "power.keepAwake": false,
}

describe("machine policy settings", () => {
  test("requires a complete typed answer; never writes fallback defaults after a failed read", () => {
    expect(
      parsePolicy(
        JSON.stringify({
          ...policy,
          title: "Work",
          "watch.idleCpuPercent": 10,
        }),
      ),
    ).toEqual(policy)
    for (const raw of [
      "",
      "not json",
      "{}",
      JSON.stringify({ ...policy, "autosave.keep": 0 }),
      JSON.stringify({ ...policy, "autosave.keep": 1.5 }),
      JSON.stringify({ ...policy, "autosave.enabled": "false" }),
    ])
      expect(parsePolicy(raw)).toBeNull()
  })
  test("reads the selected instance and writes only changed keys, with JSON last", () => {
    expect(policyReadArgs("dev-settings")).toEqual([
      "config",
      "-i",
      "dev-settings",
      "--json",
    ])
    expect(
      policyWriteArgs("dev-settings", policy, {
        ...policy,
        "autosave.keep": 6,
        "power.keepAwake": true,
      }),
    ).toEqual([
      "config",
      "-i",
      "dev-settings",
      "autosave.keep=6",
      "power.keepAwake=true",
      "--json",
    ])
    expect(() =>
      policyWriteArgs("dev-settings", policy, {
        ...policy,
        "stow.idleMinutes": NaN,
      }),
    ).toThrow()
  })
})

const base = {
  phase: "running" as const,
  setup: false,
  busy: false,
  hostReady: true,
  instance: true,
  forwardInput: true,
  keyboardCaptured: false,
  resizable: true,
  modal: false,
  systemKeys: "allowed" as const,
}
describe("native toolbar parity", () => {
  test("power and input commands follow phase and guest readiness", () => {
    const running = nativeMenuState(base)
    expect(running["vm-start"]).toBe(false)
    for (const id of [
      "vm-pause",
      "vm-sleep",
      "vm-lock",
      "vm-save",
      "vm-files",
      "capture-keyboard",
    ])
      expect(running[id]).toBe(true)
    expect(running["view-actual-size"]).toBe(false)
    expect(running["view-screen-size"]).toBe(true)
    const fixed = nativeMenuState({ ...base, resizable: false })
    expect(fixed["view-actual-size"]).toBe(true)
    expect(fixed["view-screen-size"]).toBe(false)
    for (const phase of ["paused", "asleep"] as const) {
      const held = nativeMenuState({ ...base, phase, forwardInput: false })
      expect(held["vm-resume"]).toBe(true)
      for (const id of [
        "vm-sleep",
        "vm-lock",
        "vm-files",
        "capture-keyboard",
        "send-ctrl-alt-delete",
      ])
        expect(held[id]).toBe(false)
    }
  })
  test("input commands require a running screen and actual capture state", () => {
    const inputActions = [
      "capture-keyboard",
      "release-keyboard",
      "allow-system-keys",
      "send-windows-key",
      "send-ctrl-alt-delete",
    ]
    const running = nativeMenuState(base)
    expect(running["capture-keyboard"]).toBe(true)
    expect(running["release-keyboard"]).toBe(false)
    const captured = nativeMenuState({ ...base, keyboardCaptured: true })
    expect(captured["capture-keyboard"]).toBe(false)
    expect(captured["release-keyboard"]).toBe(true)
    for (const phase of ["stopped", "missing"] as const) {
      const unavailable = nativeMenuState({
        ...base,
        phase,
        instance: phase !== "missing",
        keyboardCaptured: true,
      })
      for (const id of inputActions) expect(unavailable[id]).toBe(false)
    }
  })

  test("modal and busy states cannot act on a background machine", () => {
    const modal = nativeMenuState({
      ...base,
      modal: true,
      keyboardCaptured: true,
    })
    expect(Object.entries(modal).filter(([, on]) => on)).toEqual([
      ["release-keyboard", true],
    ])
    const busy = nativeMenuState({ ...base, busy: true, forwardInput: false })
    for (const id of [
      "vm-start",
      "vm-stop",
      "vm-reboot",
      "vm-pause",
      "vm-resume",
      "vm-sleep",
      "vm-lock",
      "vm-kill",
      "vm-save",
      "vm-delete",
      "vm-choose",
    ])
      expect(busy[id]).toBe(false)
    expect(nativeMenuState({ ...base, phase: null })["vm-start"]).toBe(false)
  })
  test("suppresses machine actions throughout first-run setup", () => {
    const setup = nativeMenuState({
      ...base,
      phase: "missing",
      instance: false,
      forwardInput: false,
      setup: true,
    })
    expect(setup.settings).toBe(true)
    expect(
      Object.entries(setup)
        .filter(([id]) => id !== "settings")
        .some(([, enabled]) => enabled),
    ).toBe(false)
  })

  test("offers the Accessibility explanation only while permission is missing", () => {
    expect(nativeMenuState(base)["allow-system-keys"]).toBe(false)
    expect(
      nativeMenuState({ ...base, systemKeys: null })["allow-system-keys"],
    ).toBe(false)
    const missing = { ...base, systemKeys: "needsPermission" as const }
    expect(nativeMenuState(missing)["allow-system-keys"]).toBe(true)
    expect(
      nativeMenuState({ ...missing, modal: true })["allow-system-keys"],
    ).toBe(false)
  })
})
