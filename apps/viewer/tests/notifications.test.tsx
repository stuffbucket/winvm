import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { JSX } from "react"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { NotificationsTab } = await import(
  "../ui/src/features/settings/NotificationsTab"
)
const { parseSettings, useViewerSettings } = await import(
  "../ui/src/features/settings/settings"
)
const notify = await import("../ui/src/features/settings/notify")
const { FakeSettings } = await import("./settings-fake")
const dom = await import("./settings-dom")
const { button, checked, click, problemOf, row, settle, switchIn } = dom

type State = import("../ui/src/features/settings/notify").PermissionState

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
})
afterAll(() => GlobalRegistrator.unregister())

function Tab(): JSX.Element {
  return <NotificationsTab viewer={useViewerSettings()} />
}

async function render(
  state: State,
  settings: Record<string, boolean> = {},
): Promise<{ host: HTMLElement; fake: InstanceType<typeof FakeSettings> }> {
  const fake = new FakeSettings([])
  fake.notify = state
  Object.assign(fake.settings, settings)
  fake.install()
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(() => {
    root?.render(<Tab />)
    return Promise.resolve()
  })
  await settle()
  return { host, fake }
}

const PERMISSION = "Notifications from winvm"
const permission = (host: HTMLElement): string =>
  row(host, PERMISSION).querySelector(".settings-row__hint")?.textContent ?? ""
const fixes = (host: HTMLElement): string[] =>
  [...row(host, PERMISSION).querySelectorAll("button")].map(
    (b) => b.textContent,
  )

describe("the Notifications tab", () => {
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
      const [text, offered] = want[state]
      expect([state, permission(host).includes(text)]).toEqual([state, true])
      expect([state, fixes(host)]).toEqual([state, offered])
      act(() => root?.unmount())
      root = null
      document.body.replaceChildren()
    }
  })

  test("shows why this copy can't post", async () => {
    const { host } = await render("unavailable")
    expect(permission(host)).toContain("TEST: not running from an app bundle")
  })

  test("asks macOS only when the user presses Allow", async () => {
    const { host, fake } = await render("not-asked")
    expect(fake.allows).toBe(0)
    await click(button(host, "Allow Notifications…"))
    expect(fake.allows).toBe(1)
    expect(permission(host)).toBe("winvm can show notifications.")
    expect(fixes(host)).toEqual([])
  })

  test("opens winvm's page in System Settings", async () => {
    const { host, fake } = await render("denied")
    await click(button(host, "Open System Settings"))
    expect(fake.opened).toBe(1)
  })

  test("reads each kind's switch from the shared settings and saves a change at once", async () => {
    const { host, fake } = await render("allowed", {
      "notifications.updates": false,
    })
    expect(checked(switchIn(host, "Agent access requests"))).toBe(true)
    expect(checked(switchIn(host, "Updates"))).toBe(false)
    await click(switchIn(host, "Agent access requests"))
    expect(fake.writes("settings")).toEqual([
      ["settings", "notifications.agentAccess=false", "--json"],
    ])
    expect(checked(switchIn(host, "Agent access requests"))).toBe(false)
    const hint = row(host, "Agent access requests").querySelector(
      ".settings-row__hint",
    )
    expect(
      switchIn(host, "Agent access requests").getAttribute("aria-describedby"),
    ).toBe(hint?.id ?? "missing")
    expect(fake.calls.filter((c) => c[0] === "settings")).toHaveLength(2)
  })

  test("puts a switch back and says why under its row when saving fails", async () => {
    const { host, fake } = await render("allowed")
    fake.failWrites = true
    await click(switchIn(host, "Updates"))
    expect(checked(switchIn(host, "Updates"))).toBe(true)
    expect(problemOf(host, "Updates")).toContain("Couldn't save that setting")
    expect(problemOf(host, "Updates")).toContain("settings.json is read-only")
  })

  test("a settings file that can't be read offers to try again and shows no invented values", async () => {
    const fake = new FakeSettings([])
    fake.failReads = true
    fake.install()
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    await act(() => {
      root?.render(<Tab />)
      return Promise.resolve()
    })
    await settle()
    expect(host.textContent).toContain("Couldn't read your settings")
    expect(checked(switchIn(host, "Updates"))).toBe(false)
    expect(switchIn(host, "Updates").hasAttribute("data-disabled")).toBe(true)
    fake.failReads = false
    await click(button(host, "Try Again"))
    expect(checked(switchIn(host, "Updates"))).toBe(true)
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

  test("settings are what the CLI says, or nothing; never a guess", () => {
    expect(parseSettings("not json")).toBeNull()
    expect(
      parseSettings(JSON.stringify({ "notifications.agentAccess": false })),
    ).toBeNull()
  })

  test("a click's target opens only a known Settings tab", () => {
    expect(notify.tabOf("settings/agents")).toBe("agents")
    expect(notify.tabOf("settings/notifications")).toBe("notifications")
    expect(notify.tabOf("updates")).toBe(null)
    expect(notify.tabOf(null)).toBe(null)
  })
})
