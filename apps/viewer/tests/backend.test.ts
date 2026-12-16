import { afterEach, beforeEach, describe, expect, it } from "bun:test"

import {
  buildWindowsImage,
  downloadWindowsMedia,
  errorMessage,
  isSidecarError,
  migrateMcpServers,
  normalizeSidecarFailure,
  pickWindowsIso,
  SidecarError,
  type SidecarFailure,
  setDisplaySize,
  shareStart,
  windowsMediaState,
  winvm,
} from "../ui/src/backend"
import { copy } from "./copy"
import { rejectLikeTauri } from "./reject-like-tauri"

const timeout: SidecarFailure = {
  kind: "timeout",
  operation: "status",
  message: "`winvm status` didn't answer in 45 seconds, so it was stopped.",
  stdout: "half\n",
  stderr: "",
  code: null,
  signal: null,
  timeoutMs: 45_000,
  detail: null,
}

let rejection: unknown = null
let answer: unknown = null
let deliver = (_value: unknown): void => {}
const asked: { cmd: string; args: unknown }[] = []

const hadWindow = "window" in globalThis
beforeEach(() => {
  rejection = null
  answer = null
  asked.length = 0
  deliver = (_value: unknown): void => {}
  class FakeChannel {
    constructor(onmessage: (value: unknown) => void) {
      deliver = onmessage
    }
  }
  const invoke = (cmd: string, args?: unknown): Promise<unknown> => {
    asked.push({ cmd, args })
    if (cmd === "windows_iso_folder") return Promise.resolve("/Users/test/isos")
    return rejection === null
      ? Promise.resolve(answer)
      : rejectLikeTauri(rejection)
  }
  if (!hadWindow) Object.assign(globalThis, { window: {} })
  Object.assign(globalThis.window, {
    __TAURI__: { core: { invoke, Channel: FakeChannel } },
  })
})
afterEach(() => {
  delete (globalThis.window as { __TAURI__?: unknown }).__TAURI__
  if (!hadWindow) delete (globalThis as { window?: unknown }).window
})

describe("normalizeSidecarFailure", () => {
  it("keeps a structured failure as it came", () => {
    expect(normalizeSidecarFailure(timeout, "status")).toEqual(timeout)
  })

  it("fills what an older or partial object leaves out", () => {
    expect(
      normalizeSidecarFailure(
        { kind: "missing", operation: "status", message: "gone" },
        "status",
      ),
    ).toEqual({
      kind: "missing",
      operation: "status",
      message: "gone",
      stdout: "",
      stderr: "",
      code: null,
      signal: null,
      timeoutMs: null,
      detail: null,
    })
  })

  it("reads a legacy string rejection: a file not found is a missing helper, anything else would not launch", () => {
    const missing = normalizeSidecarFailure(
      "No such file or directory (os error 2)",
      "status",
    )
    expect(missing.kind).toBe("missing")
    expect(missing.detail).toBe("No such file or directory (os error 2)")
    const other = normalizeSidecarFailure(
      "not a winvm command this app runs: None",
      "status",
    )
    expect(other.kind).toBe("launch")
    expect(other.message).toBe("not a winvm command this app runs: None")
  })

  it("never turns an object into [object Object]", () => {
    expect(
      normalizeSidecarFailure({ what: "?" }, "status").message,
    ).not.toContain("[object Object]")
    expect(
      normalizeSidecarFailure({ kind: "bogus", message: "odd" }, "status"),
    ).toMatchObject({ kind: "launch", message: "odd" })
  })
})

describe("winvm()", () => {
  it("resolves a normal nonzero exit as Output, as before, with the failure attached", async () => {
    rejection = {
      kind: "exit",
      operation: "pause",
      message: "no",
      stdout: "",
      stderr: "::error::no\n",
      code: 3,
      signal: null,
      timeoutMs: null,
      detail: null,
    }
    const out = await winvm("pause", "-i", "demo")
    expect(out.code).toBe(3)
    expect(out.stdout).toBe("")
    expect(out.stderr).toBe("::error::no\n")
    expect(out.failure?.kind).toBe("exit")
  })

  it("gives a signalled exit code -1, as the old Output did", async () => {
    rejection = {
      kind: "exit",
      operation: "status",
      message: "signal 9",
      stdout: "",
      stderr: "",
      code: null,
      signal: 9,
      timeoutMs: null,
      detail: null,
    }
    const out = await winvm("status", "--json")
    expect(out.code).toBe(-1)
    expect(out.failure?.signal).toBe(9)
  })

  it("passes a clean answer through", async () => {
    answer = { code: 0, stdout: "{}\n", stderr: "" }
    expect(await winvm("status", "--json")).toEqual({
      code: 0,
      stdout: "{}\n",
      stderr: "",
    })
  })

  it("throws a SidecarError with actionable copy for a timeout", async () => {
    rejection = timeout
    const e: unknown = await winvm("status", "--json").catch((x: unknown) => x)
    expect(isSidecarError(e)).toBe(true)
    expect(e instanceof SidecarError && e.failure.kind).toBe("timeout")
    expect(errorMessage(e)).toBe(
      copy("sidecar.timeout", { operation: "status", seconds: "45" }),
    )
  })

  it("throws a SidecarError for a missing helper", async () => {
    rejection = {
      kind: "missing",
      operation: "status",
      message: "gone",
      stdout: "",
      stderr: "",
      code: null,
      signal: null,
      timeoutMs: null,
      detail: "os error 2",
    }
    const e: unknown = await winvm("status", "--json").catch((x: unknown) => x)
    expect(isSidecarError(e)).toBe(true)
    expect(errorMessage(e)).toBe(copy("sidecar.missing"))
  })

  it("throws a SidecarError for an older string rejection, with the string kept", async () => {
    rejection = "Permission denied (os error 13)"
    const e: unknown = await winvm("doctor", "--json").catch((x: unknown) => x)
    expect(isSidecarError(e)).toBe(true)
    expect(errorMessage(e)).toBe(
      copy("sidecar.launch", {
        operation: "doctor",
        detail: "Permission denied (os error 13)",
      }),
    )
  })
})

describe("shareStart()", () => {
  it("resolves an early exit as Output and throws a timed-out handshake", async () => {
    rejection = {
      kind: "exit",
      operation: "mcp serve",
      message: "no",
      stdout: "",
      stderr: "::error::busy\n",
      code: 1,
      signal: null,
      timeoutMs: null,
      detail: null,
    }
    expect((await shareStart("demo")).code).toBe(1)
    rejection = { ...timeout, operation: "mcp serve", timeoutMs: 60_000 }
    const e: unknown = await shareStart("demo").catch((x: unknown) => x)
    expect(isSidecarError(e)).toBe(true)
    expect(errorMessage(e)).toBe(
      copy("sidecar.timeout", { operation: "mcp serve", seconds: "60" }),
    )
  })
})

describe("Windows media bridge", () => {
  it("downloads through a validated progress channel and reads persisted state", async () => {
    answer = "/managed/windows.iso"
    const progress: unknown[] = []
    const download = downloadWindowsMedia((next) => progress.push(next))
    deliver({ kind: "contacting" })
    deliver({ kind: "downloading", received: 25, total: 100 })
    deliver({ kind: "private", url: "signed secret" })
    expect(await download).toBe("/managed/windows.iso")
    expect(progress).toEqual([
      { kind: "contacting" },
      { kind: "downloading", received: 25, total: 100 },
    ])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ cmd: "windows_media_download" })
    expect(asked[0]?.args).toHaveProperty("progress")

    asked.length = 0
    answer = { kind: "ready", path: "/managed/windows.iso" }
    expect(await windowsMediaState()).toEqual({
      kind: "ready",
      path: "/managed/windows.iso",
    })
    expect(asked).toEqual([{ cmd: "windows_media_state", args: undefined }])

    answer = { kind: "ready" }
    await expect(windowsMediaState()).rejects.toThrow(
      "invalid Windows media state",
    )
  })

  it("uses a single-file ISO picker without copying the selection", async () => {
    answer = "/external/Windows.iso"
    expect(await pickWindowsIso("Choose Windows")).toBe("/external/Windows.iso")
    expect(asked).toEqual([
      { cmd: "windows_iso_folder", args: undefined },
      {
        cmd: "plugin:dialog|open",
        args: {
          options: {
            multiple: false,
            directory: false,
            title: "Choose Windows",
            defaultPath: "/Users/test/isos",
            filters: [{ name: "Windows ISO", extensions: ["iso"] }],
          },
        },
      },
    ])
  })

  it("sends the chosen ISO and a validated progress channel to the image builder", async () => {
    answer = { code: 0, stdout: "built\n", stderr: "" }
    const progress: string[] = []
    const built = buildWindowsImage("/managed/windows.iso", (next) => {
      progress.push(next.kind)
    })
    deliver({ kind: "installing" })
    deliver({ kind: "internal-detail", path: "/private/file" })

    expect((await built).code).toBe(0)
    expect(progress).toEqual(["installing"])
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      cmd: "windows_image_build",
      args: { iso: "/managed/windows.iso" },
    })
    expect(asked[0]?.args).toHaveProperty("progress")
  })
})

describe("setDisplaySize", () => {
  it("sends current and target display points to the native window", async () => {
    await setDisplaySize(
      { width: 1000, height: 700 },
      { width: 960, height: 600 },
    )
    expect(asked).toEqual([
      {
        cmd: "set_display_size",
        args: {
          currentWidth: 1000,
          currentHeight: 700,
          targetWidth: 960,
          targetHeight: 600,
        },
      },
    ])
  })
})

describe("errorMessage", () => {
  it("reads errors, strings and structured failures alike", () => {
    expect(errorMessage(new Error("plain"))).toBe("plain")
    expect(errorMessage("text")).toBe("text")
    expect(errorMessage(timeout)).toBe(
      copy("sidecar.timeout", { operation: "status", seconds: "45" }),
    )
  })
})

describe("migrateMcpServers", () => {
  it("runs winvm mcp migrate and logs what it said", async () => {
    answer = {
      code: 0,
      stdout: "Claude Desktop: replaced winvm-demo with winvm.\n",
      stderr: "",
    }
    await migrateMcpServers()
    expect(asked).toEqual([
      { cmd: "winvm", args: { args: ["mcp", "migrate"] } },
      {
        cmd: "trace",
        args: {
          line: "winvm mcp migrate (exit 0): Claude Desktop: replaced winvm-demo with winvm.",
        },
      },
    ])
  })

  it("logs a failure instead of throwing", async () => {
    const lines: string[] = []
    Object.assign(globalThis.window, {
      __TAURI__: {
        core: {
          invoke: (cmd: string, args?: { line?: string }): Promise<unknown> => {
            if (cmd === "trace") lines.push(args?.line ?? "")
            return cmd === "winvm"
              ? rejectLikeTauri("No such file or directory (os error 2)")
              : Promise.resolve(null)
          },
        },
      },
    })
    await migrateMcpServers()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toStartWith("winvm mcp migrate failed: ")
  })
})
