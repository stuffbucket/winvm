import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { JSX } from "react"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { SettingsDialog } = await import(
  "../ui/src/features/settings/SettingsDialog"
)
const { useViewerSettings } = await import(
  "../ui/src/features/settings/settings"
)
const { FakeSettings } = await import("./settings-fake")
const dom = await import("./settings-dom")
const { button, checked, click, press, problemOf, row, selectedTab } = dom
const { settle, statusOf, switchIn, tabNamed } = dom

type Tab = import("../ui/src/features/settings/notify").SettingsTab
type Keys = "allowed" | "needsPermission" | "unavailable" | null

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
})
afterAll(() => GlobalRegistrator.unregister())

let allowed = 0

function Dialog(p: {
  instance: string | null
  names: readonly string[]
  focus?: Tab | null
  systemKeys?: Keys
}): JSX.Element {
  const viewer = useViewerSettings()
  return (
    <SettingsDialog
      instance={p.instance}
      names={p.names}
      phase="stopped"
      guestReady={false}
      viewer={viewer}
      systemKeys={p.systemKeys ?? null}
      onAllowSystemKeys={() => {
        allowed += 1
      }}
      focus={p.focus ?? null}
      onClose={() => undefined}
    />
  )
}

async function render(
  fake: InstanceType<typeof FakeSettings>,
  props: Parameters<typeof Dialog>[0],
): Promise<HTMLElement> {
  allowed = 0
  fake.install()
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(() => {
    root?.render(<Dialog {...props} />)
    return Promise.resolve()
  })
  await settle()
  return host
}

describe("which tab opens", () => {
  test("General when this window shows no VM, and the VM tab says there are none", async () => {
    const fake = new FakeSettings([])
    const host = await render(fake, { instance: null, names: [] })
    expect(selectedTab(host)).toBe("General")
    expect(
      [...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent),
    ).toEqual(["General", "Notifications", "AI Agents", "VM"])
    await click(tabNamed(host, "VM"))
    expect(host.textContent).toContain("No VMs yet")
    expect(fake.calls.filter((c) => c[0] === "config")).toEqual([])
  })

  test("the VM tab with this window's VM, when Settings opens from a VM", async () => {
    const fake = new FakeSettings(["work", "build"])
    const host = await render(fake, {
      instance: "build",
      names: ["work", "build"],
    })
    expect(selectedTab(host)).toBe("VM")
    expect(document.activeElement?.id).toBe("settings-title")
    expect(fake.calls).toContainEqual(["config", "-i", "build", "--json"])
    expect(row(host, "Settings for").textContent).toContain("build")
  })

  test("the tab a notification names, and again when another one is clicked", async () => {
    const fake = new FakeSettings(["work"])
    const host = await render(fake, {
      instance: "work",
      names: ["work"],
      focus: "notifications",
    })
    expect(selectedTab(host)).toBe("Notifications")
    await act(() => {
      root?.render(<Dialog instance="work" names={["work"]} focus="agents" />)
      return Promise.resolve()
    })
    await settle()
    expect(selectedTab(host)).toBe("AI Agents")
  })
})

describe("the VM tab", () => {
  test("saves a switch the moment it changes, and says so", async () => {
    const fake = new FakeSettings(["work"])
    const host = await render(fake, { instance: "work", names: ["work"] })
    const watch = switchIn(host, "Background idle monitoring")
    expect(checked(watch)).toBe(true)
    await click(watch)
    expect(fake.writes("config")).toEqual([
      ["config", "-i", "work", "watch.enabled=false", "--json"],
    ])
    expect(checked(switchIn(host, "Background idle monitoring"))).toBe(false)
    expect(statusOf(host, "Background idle monitoring")).toBe("Saved")
    expect(
      row(host, "Save when Windows is idle").hasAttribute("data-disabled"),
    ).toBe(true)
  })

  test("puts a switch back and says why under its row when saving fails", async () => {
    const fake = new FakeSettings(["work"])
    const host = await render(fake, { instance: "work", names: ["work"] })
    fake.failWrites = true
    await click(switchIn(host, "Keep the Mac awake while this machine runs"))
    const label = "Keep the Mac awake while this machine runs"
    expect(checked(switchIn(host, label))).toBe(false)
    expect(problemOf(host, label)).toContain("Couldn't save that setting")
    const details = row(host, label).querySelector("details")
    expect(details?.textContent).toContain("config.json is read-only")
    expect(statusOf(host, label)).toBe("")
  })

  test("saves a number when a step is committed, and puts it back when refused", async () => {
    const fake = new FakeSettings(["work"])
    const host = await render(fake, { instance: "work", names: ["work"] })
    const keep = "Automatic saves to keep"
    await press(button(row(host, keep), "Increase Automatic saves to keep"))
    expect(fake.writes("config").at(-1)).toEqual([
      "config",
      "-i",
      "work",
      "autosave.keep=4",
      "--json",
    ])
    const input = (): string =>
      row(host, keep).querySelector("input")?.value ?? ""
    expect(input()).toBe("4")
    fake.failWrites = true
    await press(button(row(host, keep), "Increase Automatic saves to keep"))
    expect(input()).toBe("4")
    expect(problemOf(host, keep)).toContain("Couldn't save that setting")
  })

  test("saves a typed number on Enter, kept within its range, and once", async () => {
    const fake = new FakeSettings(["work"])
    const host = await render(fake, { instance: "work", names: ["work"] })
    const field = row(host, "Idle minutes before saving").querySelector("input")
    if (field === null) throw new Error("no field")
    await act(async () => {
      field.focus()
      Reflect.set(HTMLInputElement.prototype, "value", "0", field)
      field.dispatchEvent(new Event("input", { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      )
      await Promise.resolve()
    })
    await settle()
    const written = [
      ["config", "-i", "work", "autosave.idleMinutes=1", "--json"],
    ]
    expect(fake.writes("config")).toEqual(written)
    await act(async () => {
      field.blur()
      await Promise.resolve()
    })
    await settle()
    expect(fake.writes("config")).toEqual(written)
  })

  test("a VM that can't be read says so, with a way to try again, and invents nothing", async () => {
    const fake = new FakeSettings(["work"])
    fake.vms = []
    const host = await render(fake, { instance: "work", names: ["work"] })
    expect(host.textContent).toContain("Couldn't read work's settings")
    expect(host.textContent).toContain('no such instance "work"')
    expect(checked(switchIn(host, "Background idle monitoring"))).toBe(false)
    expect(
      switchIn(host, "Background idle monitoring").hasAttribute(
        "data-disabled",
      ),
    ).toBe(true)
    fake.vms = ["work"]
    await click(button(host, "Try Again"))
    expect(checked(switchIn(host, "Background idle monitoring"))).toBe(true)
  })
})

describe("the General tab", () => {
  test("saves the pause overlay at once and puts it back when it can't", async () => {
    const fake = new FakeSettings([])
    const host = await render(fake, { instance: null, names: [] })
    const label = "Show an overlay while Windows is paused"
    await click(switchIn(host, label))
    expect(fake.settings["viewer.pauseOverlay"]).toBe(false)
    expect(checked(switchIn(host, label))).toBe(false)
    fake.failWrites = true
    await click(switchIn(host, label))
    expect(checked(switchIn(host, label))).toBe(false)
    expect(problemOf(host, label)).toContain("settings.json is read-only")
  })

  test("says system shortcuts go to Windows once Accessibility allows it", async () => {
    const host = await render(new FakeSettings([]), {
      instance: null,
      names: [],
      systemKeys: "allowed",
    })
    const r = row(host, "Mac system shortcuts")
    expect(r.textContent).toContain("go to Windows")
    expect(r.querySelector("button")).toBeNull()
  })

  test("offers Accessibility settings while permission is missing", async () => {
    const host = await render(new FakeSettings([]), {
      instance: null,
      names: [],
      systemKeys: "needsPermission",
    })
    const r = row(host, "Mac system shortcuts")
    expect(r.textContent).toContain("Privacy & Security → Accessibility")
    await click(button(r, "Open System Settings"))
    expect(allowed).toBe(1)
  })

  test("explains a tap macOS refused without offering settings", async () => {
    const host = await render(new FakeSettings([]), {
      instance: null,
      names: [],
      systemKeys: "unavailable",
    })
    const r = row(host, "Mac system shortcuts")
    expect(r.textContent).toContain("Quit and reopen winvm")
    expect(r.querySelector("button")).toBeNull()
  })

  test("shows nothing about shortcuts before the permission is known", async () => {
    const host = await render(new FakeSettings([]), {
      instance: null,
      names: [],
    })
    expect(host.textContent).not.toContain("Mac system shortcuts")
  })
})
