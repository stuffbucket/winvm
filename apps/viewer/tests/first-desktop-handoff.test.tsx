import { afterAll, afterEach, describe, expect, it, jest, mock } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { JSX } from "react"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const { act, forwardRef, useImperativeHandle } = await import("react")
const { createRoot } = await import("react-dom/client")

type Root = ReturnType<typeof createRoot>
let root: Root | null = null
let firstFrame: (() => void) | null = null
let reconnects = 0

interface TestScreenProps {
  onFirstFrame?: () => void
}

interface TestScreenHandle {
  sendWindowsKey(): void
  sendCtrlAltDelete(): void
  reconnect(): void
}

const realScreen = { ...(await import("../ui/src/features/screen/Screen")) }

const TestScreen = forwardRef<TestScreenHandle, TestScreenProps>(
  function TestScreen({ onFirstFrame }, ref): JSX.Element {
    firstFrame = onFirstFrame ?? null
    useImperativeHandle(ref, () => ({
      sendWindowsKey: () => undefined,
      sendCtrlAltDelete: () => undefined,
      reconnect: () => {
        reconnects += 1
      },
    }))
    return <div data-testid="desktop-screen" />
  },
)

await mock.module("../ui/src/features/screen/Screen", () => ({
  Screen: TestScreen,
}))

const { App } = await import("../ui/src/App")

class TestChannel<T> {
  readonly onmessage: (value: T) => void

  constructor(onmessage: (value: T) => void) {
    this.onmessage = onmessage
  }
}

const running = (): Record<string, unknown> => ({
  name: "default",
  title: null,
  operation: null,
  state: "running",
  vmStatus: "running",
  image: "win11-arm64",
  transient: null,
  pid: 123,
  uptimeSeconds: 1,
  cpus: 4,
  memoryMiB: 4096,
  screen: "5901",
  overlayBytes: 1,
  guest: { agent: "ok", agentVersion: "14", os: "Windows 11" },
  saves: { count: 1, bytes: 1 },
  keeper: null,
  notes: [],
})

function installBackend(): void {
  let built = false
  let started = false
  const listeners = new Map<string, ((event: { payload: unknown }) => void)[]>()
  const output = (value: unknown, code = 0): Record<string, unknown> => ({
    code,
    stdout: typeof value === "string" ? value : JSON.stringify(value),
    stderr: "",
  })
  const invoke = (
    command: string,
    value?: { args?: string[] },
  ): Promise<unknown> => {
    if (command === "events_state")
      return Promise.resolve({ up: true, restarts: 0 })
    if (command === "windows_media_state")
      return Promise.resolve({ kind: "ready", path: "/managed/windows.iso" })
    if (command === "windows_image_build") {
      built = true
      return Promise.resolve(output(""))
    }
    if (command === "close_state")
      return Promise.resolve({
        state: "idle",
        machine: null,
        command: null,
        last: null,
        resolved: [],
        session: null,
      })
    if (command !== "winvm") return Promise.resolve(null)

    const args = value?.args ?? []
    if (args[0] === "doctor")
      return Promise.resolve(
        output({ ready: true, checks: [], timeMachine: "" }),
      )
    if (args[0] === "list")
      return Promise.resolve(
        output({
          images: built
            ? [{ name: "win11-arm64", bytes: 1, created: "now" }]
            : [],
          instances: [],
          media: [],
        }),
      )
    if (args[0] === "start") {
      started = true
      return Promise.resolve(output(""))
    }
    if (args[0] === "open")
      return Promise.resolve(
        output({
          display: 1,
          vncPort: 5901,
          websocketPort: 5701,
          password: "pw",
        }),
      )
    if (args[0] === "status") {
      const single = args.includes("-i")
      if (!started)
        return Promise.resolve(
          single
            ? output(
                {
                  ...running(),
                  state: "missing",
                  vmStatus: null,
                  image: null,
                  pid: null,
                  screen: null,
                  guest: null,
                },
                1,
              )
            : output({ instances: [] }),
        )
      return Promise.resolve(
        single ? output(running()) : output({ instances: [running()] }),
      )
    }
    return Promise.resolve(output(""))
  }
  const listen = (
    name: string,
    callback: (event: { payload: unknown }) => void,
  ): Promise<() => void> => {
    listeners.set(name, [...(listeners.get(name) ?? []), callback])
    return Promise.resolve(() => {
      listeners.set(
        name,
        (listeners.get(name) ?? []).filter((item) => item !== callback),
      )
    })
  }
  Object.assign(window, {
    __TAURI__: {
      core: { invoke, Channel: TestChannel },
      event: { listen, emit: () => Promise.resolve() },
    },
  })
}

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let index = 0; index < 40; index += 1) await Promise.resolve()
  })
}

async function reachDesktopWait(): Promise<void> {
  installBackend()
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root?.render(<App />))
  await flush()
  const install = [...document.querySelectorAll("button")].find((item) =>
    item.textContent.includes("Install and start Windows"),
  )
  if (!(install instanceof HTMLButtonElement))
    throw new Error("first-run install action did not appear")
  act(() => {
    install.click()
  })
  await flush()
}

afterEach(() => {
  act(() => root?.unmount())
  root = null
  firstFrame = null
  reconnects = 0
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
  jest.useRealTimers()
})

afterAll(async () => {
  await mock.module("../ui/src/features/screen/Screen", () => realScreen)
  await GlobalRegistrator.unregister()
})

describe("the first desktop handoff", () => {
  it("keeps setup over the connected screen until the first stable frame", async () => {
    await reachDesktopWait()
    expect(
      document.querySelector('[data-testid="desktop-screen"]'),
    ).not.toBeNull()
    expect(document.body.textContent).toContain(
      "Waiting for the Windows desktop",
    )

    act(() => {
      firstFrame?.()
    })
    await flush()
    expect(document.body.textContent).not.toContain(
      "Waiting for the Windows desktop",
    )
    expect(
      document.querySelector('[data-testid="desktop-screen"]'),
    ).not.toBeNull()
  })

  it("times out without a frame and retries by reconnecting the screen", async () => {
    jest.useFakeTimers()
    await reachDesktopWait()
    act(() => {
      void jest.advanceTimersByTime(30_000)
    })
    await flush()
    expect(document.body.textContent).toContain(
      "Windows started, but its screen did not appear",
    )

    const retry = [...document.querySelectorAll("button")].find((item) =>
      item.textContent.includes("Try showing Windows"),
    )
    if (!(retry instanceof HTMLButtonElement))
      throw new Error("display retry action did not appear")
    act(() => {
      retry.click()
    })
    expect(reconnects).toBe(1)
    expect(document.body.textContent).toContain(
      "Waiting for the Windows desktop",
    )
  })
})
