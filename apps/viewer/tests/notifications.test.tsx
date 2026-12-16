import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { Notifications } = await import(
  "../ui/src/features/settings/Notifications"
)
const notify = await import("../ui/src/features/settings/notify")

type State = import("../ui/src/features/settings/notify").PermissionState

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
})
afterAll(() => GlobalRegistrator.unregister())

interface Fake {
  state: State
  settings: Record<string, boolean>
  writes: string[][]
  allows: number
  opened: number
  failWrites: boolean
}

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  })
}

async function render(
  state: State,
  settings: Record<string, boolean> = {},
): Promise<{ host: HTMLElement; fake: Fake }> {
  const fake: Fake = {
    state,
    settings: { "viewer.pauseOverlay": true, ...settings },
    writes: [],
    allows: 0,
    opened: 0,
    failWrites: false,
  }
  const status = (): unknown => ({
    state: fake.state,
    reason:
      fake.state === "unavailable"
        ? "TEST: not running from an app bundle"
        : null,
  })
  Object.assign(window, {
    __TAURI__: {
      core: {
        invoke: (cmd: string, args?: { args?: string[] }) => {
          if (cmd === "notifications_status") return Promise.resolve(status())
          if (cmd === "notifications_allow") {
            fake.allows += 1
            fake.state = "allowed"
            return Promise.resolve(status())
          }
          if (cmd === "notifications_open_settings") {
            fake.opened += 1
            return Promise.resolve(null)
          }
          if (cmd === "winvm") {
            const a = args?.args ?? []
            const sets = a.filter((x) => x.includes("="))
            if (sets.length > 0) {
              fake.writes.push(a)
              if (fake.failWrites)
                return Promise.resolve({
                  code: 1,
                  stdout: "",
                  stderr: "settings.json is read-only",
                })
              for (const s of sets) {
                const [k, v] = s.split("=")
                fake.settings[k ?? ""] = v === "true"
              }
            }
            return Promise.resolve({
              code: 0,
              stdout: JSON.stringify(fake.settings),
              stderr: "",
            })
          }
          return Promise.reject(new Error(`unexpected ${cmd}`))
        },
      },
      event: { listen: () => Promise.resolve(() => undefined) },
    },
  })
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(() => {
    root?.render(<Notifications />)
    return Promise.resolve()
  })
  await settle()
  return { host, fake }
}

const statusText = (host: HTMLElement): string =>
  host.querySelector('[role="status"]')?.textContent ?? ""
const buttons = (host: HTMLElement): string[] =>
  [...host.querySelectorAll("button")].map((b) => b.textContent ?? "")
const box = (host: HTMLElement, label: string): HTMLInputElement => {
  const found = [...host.querySelectorAll("label")].find(
    (l) => l.textContent === label,
  )
  const input = found?.querySelector("input")
  if (!(input instanceof HTMLInputElement)) throw new Error(`no ${label}`)
  return input
}

describe("the Notifications section", () => {
  test("says what macOS allows and offers the one fix that applies", async () => {
    const want: Readonly<Record<State, [string, string[]]>> = {
      allowed: ["winvm can show notifications.", []],
      denied: ["turned off in System Settings", ["Open System Settings"]],
      quiet: ["without a banner", ["Open System Settings"]],
      "not-asked": ["hasn’t been asked", ["Allow Notifications…"]],
      unavailable: ["can’t show notifications", []],
      unknown: ["didn’t say", []],
    }
    for (const state of notify.PERMISSION_STATES) {
      const { host } = await render(state)
      const [text, fixes] = want[state]
      expect([state, statusText(host).includes(text)]).toEqual([state, true])
      expect([state, buttons(host)]).toEqual([state, fixes])
      act(() => root?.unmount())
      root = null
      document.body.replaceChildren()
    }
  })

  test("shows why this copy can't post", async () => {
    const { host } = await render("unavailable")
    expect(host.textContent).toContain("TEST: not running from an app bundle")
  })

  test("asks macOS only when the user presses Allow", async () => {
    const { host, fake } = await render("not-asked")
    expect(fake.allows).toBe(0)
    const allow = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Allow Notifications…",
    )
    await act(() => {
      allow?.click()
      return Promise.resolve()
    })
    await settle()
    expect(fake.allows).toBe(1)
    expect(statusText(host)).toBe("winvm can show notifications.")
    expect(buttons(host)).toEqual([])
  })

  test("opens winvm's page in System Settings", async () => {
    const { host, fake } = await render("denied")
    await act(() => {
      host.querySelector("button")?.click()
      return Promise.resolve()
    })
    expect(fake.opened).toBe(1)
  })

  test("reads each kind's switch and saves a change at once", async () => {
    const { host, fake } = await render("allowed", {
      "notifications.updates": false,
    })
    expect(box(host, "Agent access requests").checked).toBe(true)
    expect(box(host, "Updates").checked).toBe(false)
    await act(() => {
      box(host, "Agent access requests").click()
      return Promise.resolve()
    })
    await settle()
    expect(fake.writes).toEqual([
      ["settings", "notifications.agentAccess=false", "--json"],
    ])
    expect(box(host, "Agent access requests").checked).toBe(false)
    expect(
      box(host, "Agent access requests").getAttribute("aria-describedby"),
    ).toBe("notifications-hint-agentAccess")
  })

  test("puts a switch back and says why when saving fails", async () => {
    const { host, fake } = await render("allowed")
    fake.failWrites = true
    await act(() => {
      box(host, "Updates").click()
      return Promise.resolve()
    })
    await settle()
    expect(box(host, "Updates").checked).toBe(true)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "settings.json is read-only",
    )
  })
})

describe("notification state", () => {
  test("anything unexpected from the app reads as unknown", () => {
    expect(notify.parseStatus({ state: "maybe", reason: null })).toEqual(
      notify.UNKNOWN_STATUS,
    )
    expect(notify.parseStatus(null)).toEqual(notify.UNKNOWN_STATUS)
    expect(notify.parseStatus({ state: "quiet", reason: null })).toEqual({
      state: "quiet",
      reason: null,
    })
  })

  test("kinds default on and ignore other settings", () => {
    expect(notify.parseKinds("not json")).toEqual(notify.DEFAULT_KINDS)
    expect(
      notify.parseKinds(
        JSON.stringify({
          "notifications.agentAccess": false,
          "notifications.updates": "yes",
        }),
      ),
    ).toEqual({ agentAccess: false, updates: true })
  })

  test("a click's target opens only a known Settings section", () => {
    expect(notify.sectionOf("settings/agents")).toBe("agents")
    expect(notify.sectionOf("settings/notifications")).toBe("notifications")
    expect(notify.sectionOf("updates")).toBe(null)
    expect(notify.sectionOf(null)).toBe(null)
  })
})
