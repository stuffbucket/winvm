import { describe, expect, test } from "bun:test"
import {
  downloadFailureReason,
  initialWindowsSetupState,
  type WindowsSetupState,
  windowsSetupHoldsScreen,
  windowsSetupReducer,
} from "../ui/src/features/media/state"

const reduce = (
  state: WindowsSetupState,
  ...events: Parameters<typeof windowsSetupReducer>[1][]
): WindowsSetupState => events.reduce(windowsSetupReducer, state)

describe("Windows setup state", () => {
  test("distinguishes Microsoft link timeout from a stopped transfer", () => {
    expect(
      downloadFailureReason({
        detail: "microsoft-link-timeout",
        message: "irrelevant display text",
      }),
    ).toBe("linkTimeout")
    expect(
      downloadFailureReason({
        detail: null,
        message: "Microsoft's download page did not produce a link in time",
      }),
    ).toBe("linkTimeout")
    expect(
      downloadFailureReason({
        detail: "download-stalled",
        message: "irrelevant display text",
      }),
    ).toBe("network")
  })

  test("moves from the fixed Microsoft request through real download progress", () => {
    expect(
      reduce(
        initialWindowsSetupState,
        { kind: "downloadStarted" },
        {
          kind: "downloadProgressed",
          progress: { kind: "downloading", received: 25, total: 100 },
        },
      ),
    ).toEqual({
      kind: "acquiring",
      step: "downloading",
      received: 25,
      total: 100,
    })
    expect(
      reduce(initialWindowsSetupState, {
        kind: "downloadSucceeded",
        path: "/managed/windows.iso",
      }),
    ).toEqual({
      kind: "ready",
      selection: { path: "/managed/windows.iso", source: "managed" },
    })
  })

  test("keeps external and managed selections distinct", () => {
    expect(
      reduce(initialWindowsSetupState, {
        kind: "selectedExternal",
        path: "/external/windows.iso",
      }),
    ).toEqual({
      kind: "ready",
      selection: { path: "/external/windows.iso", source: "external" },
    })
    expect(
      reduce(initialWindowsSetupState, {
        kind: "nativeMediaChanged",
        state: { kind: "ready", path: "/managed/windows.iso" },
      }),
    ).toEqual({
      kind: "ready",
      selection: { path: "/managed/windows.iso", source: "managed" },
    })
  })

  test("advances build progress monotonically and ignores late download events", () => {
    const building = reduce(
      {
        kind: "ready",
        selection: { path: "/managed/windows.iso", source: "managed" },
      },
      { kind: "buildStarted" },
      { kind: "buildProgressed", progress: { kind: "installing" } },
      { kind: "buildProgressed", progress: { kind: "preparing" } },
      { kind: "downloadProgressed", progress: { kind: "contacting" } },
    )
    expect(building).toEqual({
      kind: "building",
      selection: { path: "/managed/windows.iso", source: "managed" },
      stage: "installing",
    })
  })

  test("retains the exact selection for a build retry", () => {
    const failed = reduce(
      {
        kind: "ready",
        selection: { path: "/external/keep-me.iso", source: "external" },
      },
      { kind: "buildStarted" },
      { kind: "buildFailed" },
    )
    expect(failed).toEqual({
      kind: "failed",
      at: "build",
      selection: { path: "/external/keep-me.iso", source: "external" },
    })
    expect(reduce(failed, { kind: "buildStarted" })).toEqual({
      kind: "building",
      selection: { path: "/external/keep-me.iso", source: "external" },
      stage: "checking",
    })
  })

  test("ignores a startup probe that lands after the user acts", () => {
    const selected = reduce(initialWindowsSetupState, {
      kind: "selectedExternal",
      path: "/external/windows.iso",
    })
    expect(
      reduce(selected, {
        kind: "nativeMediaChanged",
        state: { kind: "idle" },
      }),
    ).toEqual(selected)

    const acquiring = reduce(initialWindowsSetupState, {
      kind: "downloadStarted",
    })
    expect(
      reduce(acquiring, {
        kind: "nativeMediaChanged",
        state: { kind: "idle" },
      }),
    ).toEqual(acquiring)
  })

  test("waits for both machine startup and the first desktop frame", () => {
    const starting = {
      kind: "starting",
      step: "machine",
      desktopReady: false,
    } as const
    const waiting = reduce(starting, { kind: "startSucceeded" })
    expect(waiting).toEqual({ kind: "starting", step: "display" })
    expect(reduce(waiting, { kind: "desktopReady" })).toEqual(
      initialWindowsSetupState,
    )

    const earlyFrame = reduce(starting, { kind: "desktopReady" })
    expect(earlyFrame).toEqual({
      kind: "starting",
      step: "machine",
      desktopReady: true,
    })
    expect(reduce(earlyFrame, { kind: "startSucceeded" })).toEqual(
      initialWindowsSetupState,
    )
    expect(reduce(earlyFrame, { kind: "startFailed" })).toEqual({
      kind: "failed",
      at: "start",
    })
  })

  test("turns failed startup and display handoff into distinct retries", () => {
    const failedStart = reduce(
      { kind: "starting", step: "machine", desktopReady: false },
      { kind: "startFailed" },
    )
    expect(failedStart).toEqual({ kind: "failed", at: "start" })
    expect(reduce(failedStart, { kind: "startRetry" })).toEqual({
      kind: "starting",
      step: "machine",
      desktopReady: false,
    })

    const failedDisplay = reduce(
      { kind: "starting", step: "display" },
      { kind: "displayTimedOut" },
    )
    expect(failedDisplay).toEqual({ kind: "failed", at: "display" })
    expect(reduce(failedDisplay, { kind: "displayRetry" })).toEqual({
      kind: "starting",
      step: "display",
    })
    expect(reduce(failedDisplay, { kind: "desktopReady" })).toEqual(
      initialWindowsSetupState,
    )
  })

  test("holds the setup surface only across build and first-start handoff", () => {
    const selection = {
      path: "/managed/windows.iso",
      source: "managed" as const,
    }
    for (const state of [
      { kind: "welcome", notice: null },
      { kind: "acquiring", step: "contacting" },
      { kind: "ready", selection },
      { kind: "failed", at: "download", reason: "network" },
      { kind: "failed", at: "build", selection },
    ] satisfies WindowsSetupState[])
      expect(windowsSetupHoldsScreen(state)).toBe(false)

    for (const state of [
      { kind: "building", selection, stage: "checking" },
      { kind: "starting", step: "machine", desktopReady: false },
      { kind: "starting", step: "display" },
      { kind: "failed", at: "start" },
      { kind: "failed", at: "display" },
    ] satisfies WindowsSetupState[])
      expect(windowsSetupHoldsScreen(state)).toBe(true)
  })

  test("holds the setup surface through the start handoff", () => {
    const starting = reduce(
      {
        kind: "building",
        selection: { path: "/managed/windows.iso", source: "managed" },
        stage: "finishing",
      },
      { kind: "buildSucceeded" },
      { kind: "nativeMediaChanged", state: { kind: "idle" } },
    )
    expect(starting).toEqual({
      kind: "starting",
      step: "machine",
      desktopReady: false,
    })
  })
})
