import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { JSX } from "react"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { AgentsTab, describeChange } = await import(
  "../ui/src/features/settings/AgentsTab"
)
const agents = await import("../ui/src/features/settings/agents")
const { FakeSettings, HOME } = await import("./settings-fake")
const dom = await import("./settings-dom")
const { button, click, problemOf, row, settle, statusOf } = dom

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
})
afterAll(() => GlobalRegistrator.unregister())

function Tab(): JSX.Element {
  return <AgentsTab agents={agents.useAgents()} />
}

async function render(
  fake: InstanceType<typeof FakeSettings>,
): Promise<HTMLElement> {
  fake.install()
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(() => {
    root?.render(<Tab />)
    return Promise.resolve()
  })
  await settle()
  return host
}

const pressed = (host: HTMLElement, label: string): string[] =>
  [...row(host, label).querySelectorAll('[aria-pressed="true"]')].map(
    (b) => b.textContent,
  )
const choose = (host: HTMLElement, label: string, choice: string) =>
  click(button(row(host, label), choice))

describe("the AI Agents tab", () => {
  test("shows every VM off, with each VM's transfer folder, read once", async () => {
    const fake = new FakeSettings(["dev", "work"])
    const host = await render(fake)
    expect(pressed(host, "MCP tools")).toEqual(["Off"])
    expect(pressed(host, "cua")).toEqual(["Off"])
    expect(
      [...row(host, "MCP tools").querySelectorAll("button")].map(
        (b) => b.textContent,
      ),
    ).toEqual(["Off", "Observe", "Interact", "Full"])
    expect(row(host, "~/winvm-transfer/dev").textContent).toContain(
      "Read and write, for dev",
    )
    expect(row(host, "~/winvm-transfer/work")).toBeDefined()
    expect(fake.calls).toEqual([["agents", "--policy"]])
  })

  test("widening waits for Touch ID, names the change, then says Saved", async () => {
    const fake = new FakeSettings(["dev"])
    fake.touchId = "hold"
    const host = await render(fake)
    await choose(host, "MCP tools", "Observe")
    expect(statusOf(host, "MCP tools")).toBe("Waiting for Touch ID…")
    expect(pressed(host, "MCP tools")).toEqual(["Observe"])
    expect(fake.applies).toEqual([
      {
        agents: { winvm: { mcp: "observe" } },
        change: "give agents Observe access to every VM through MCP tools",
      },
    ])
    await act(async () => {
      fake.release()
      await Promise.resolve()
    })
    await settle()
    expect(statusOf(host, "MCP tools")).toBe("Saved")
    expect(pressed(host, "MCP tools")).toEqual(["Observe"])
    expect(fake.agents).toEqual({ winvm: { mcp: "observe" } })
  })

  test("a cancelled Touch ID puts the level back and says nothing changed", async () => {
    const fake = new FakeSettings(["dev"])
    fake.touchId = "cancel"
    const host = await render(fake)
    act(() => {
      button(row(host, "cua"), "Full").focus()
    })
    await choose(host, "cua", "Full")
    expect(pressed(host, "cua")).toEqual(["Off"])
    expect(document.activeElement?.textContent).toBe("Off")
    expect(problemOf(host, "cua")).toBe("Not changed — Touch ID was cancelled")
    expect(
      row(host, "cua").querySelector('.problem-note[role="status"]'),
    ).not.toBeNull()
    expect(fake.agents).toBeNull()
  })

  test("a Touch ID macOS refuses puts the level back with what macOS said", async () => {
    const fake = new FakeSettings(["dev"])
    fake.touchId = "fail"
    const host = await render(fake)
    await choose(host, "MCP tools", "Interact")
    expect(pressed(host, "MCP tools")).toEqual(["Off"])
    expect(problemOf(host, "MCP tools")).toContain(
      "Not changed — macOS didn’t confirm it’s you",
    )
    expect(problemOf(host, "MCP tools")).toContain("Biometry is locked out.")
  })

  test("narrowing never asks", async () => {
    const fake = new FakeSettings(["dev"])
    fake.agents = { winvm: { mcp: "full" } }
    fake.touchId = "cancel"
    const host = await render(fake)
    await choose(host, "MCP tools", "Observe")
    expect(fake.applies.map((a) => a.change)).toEqual([null])
    expect(pressed(host, "MCP tools")).toEqual(["Observe"])
    expect(statusOf(host, "MCP tools")).toBe("Saved")
  })

  test("adds a picked folder read-only, then asks before allowing write", async () => {
    const fake = new FakeSettings(["dev"])
    fake.picked = `${HOME}/Projects`
    const host = await render(fake)
    await click(button(host, "Add Folder…"))
    expect(fake.applies.at(-1)).toEqual({
      agents: {
        winvm: { folders: [{ path: "~/Projects", ops: ["read"] }] },
      },
      change: "let agents read ~/Projects",
    })
    expect(pressed(host, "~/Projects")).toEqual(["Read"])
    await choose(host, "~/Projects", "Write")
    expect(fake.applies.at(-1)?.change).toBe("let agents write to ~/Projects")
    expect(pressed(host, "~/Projects")).toEqual(["Read", "Write"])
    await click(button(host, "Remove ~/Projects"))
    expect(fake.applies.at(-1)?.change).toBeNull()
    expect(host.textContent).toContain("None")
  })

  test("refuses a folder that's always off-limits, and says why", async () => {
    const fake = new FakeSettings(["dev"])
    fake.picked = `${HOME}/.ssh`
    const host = await render(fake)
    await click(button(host, "Add Folder…"))
    expect(fake.applies).toEqual([])
    const add = host.querySelector(".settings-add")?.textContent ?? ""
    expect(add).toContain("Agents can’t be given ~/.ssh")
    expect(add).toContain("off-limits")
  })

  test("a policy winvm can't use reads as everything off, with a way out", async () => {
    const fake = new FakeSettings(["dev"])
    fake.agents = { winvm: { mcp: "everything" } }
    const host = await render(fake)
    expect(host.textContent).toContain(
      "Agent access can’t be read, so every agent is off",
    )
    expect(pressed(host, "MCP tools")).toEqual(["Off"])
    await click(button(host, "Turn Every Agent Off"))
    expect(fake.applies.at(-1)).toEqual({ agents: null, change: null })
    expect(fake.agents).toBeNull()
    expect(host.textContent).not.toContain("can’t be read")
  })

  test("each VM starts on the level for every VM, and keeps its own apart", async () => {
    const fake = new FakeSettings(["dev"])
    const host = await render(fake)
    const p = agents.setLevel(
      { winvm: { folders: [] }, instances: {} },
      "dev",
      "cua",
      "interact",
    )
    expect(p).toEqual({
      winvm: { folders: [] },
      instances: { dev: { folders: [], cua: "interact" } },
    })
    expect(row(host, "dev").textContent).toContain("Default (Off)")
  })
})

describe("the Touch ID prompt", () => {
  test("names each change winvm would make", () => {
    expect(
      describeChange([
        { kind: "level", iface: "mcp", scope: null, from: "off", to: "full" },
        {
          kind: "level",
          iface: "cua",
          scope: "dev",
          from: "off",
          to: "observe",
        },
        { kind: "folder", scope: null, path: "~/Downloads", op: "write" },
      ]),
    ).toBe(
      "give agents Full access to every VM through MCP tools; give agents Observe access to “dev” through cua; let agents write to ~/Downloads",
    )
  })
})
