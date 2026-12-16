import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { parsePolicy, policyJson } from "@winvm/core/agentpolicy"

import { rejectLikeTauri } from "./reject-like-tauri"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { AgentAccess, confirmReason } = await import(
  "../ui/src/features/settings/AgentAccess"
)
const agents = await import("../ui/src/features/settings/agents")
const { EMPTY, addFolder, agentsJson, setLevel, setOp, removeFolder } = agents

const HOME = "/Users/agent-test"
const env = { HOME }

type Json = Record<string, unknown> | null

const check = (
  raw: string,
): { code: number; stdout: string; stderr: string } => {
  const p = parsePolicy(JSON.parse(raw) as unknown, env)
  return typeof p === "string"
    ? { code: 1, stdout: "", stderr: `::error::${p}` }
    : { code: 0, stdout: JSON.stringify(policyJson(p)), stderr: "" }
}

const parsed = (v: Json) => {
  const p = agents.parseAgents(JSON.stringify(v))
  if (p === null) throw new Error("fixture didn't parse")
  return p
}

describe("the written policy", () => {
  test("matches what winvm agents --check writes, starting from nothing", () => {
    let p = setLevel(EMPTY, null, "mcp", "interact")
    p = setLevel(p, "dev", "cua", "observe")
    p = addFolder(p, null, "~/Downloads")
    p = setOp(p, null, "~/Downloads", "write", true)
    p = addFolder(p, null, "~/Work")
    p = removeFolder(p, null, "~/Work")
    const written = agentsJson(p)
    expect(written).toEqual({
      winvm: {
        mcp: "interact",
        folders: [{ path: "~/Downloads", ops: ["read", "write"] }],
      },
      instances: { dev: { cua: "observe" } },
    })
    expect(JSON.parse(check(JSON.stringify(written)).stdout)).toEqual(written)
  })

  test("drops inherited and off-by-default levels instead of writing them", () => {
    let p = setLevel(EMPTY, "dev", "mcp", "full")
    p = setLevel(p, "dev", "mcp", undefined)
    p = setLevel(p, null, "cua", "observe")
    p = setLevel(p, null, "cua", "off")
    expect(agentsJson(p)).toBeNull()
  })
})

describe("widening", () => {
  const wider = (before: Json, after: Json) =>
    agents.widenings(parsed(before), parsed(after))

  test("a higher level, a new folder or adding write widens", () => {
    expect(wider(null, { winvm: { mcp: "observe" } })).toEqual([
      { kind: "level", iface: "mcp", scope: null, to: "observe" },
    ])
    expect(
      wider(
        { winvm: { cua: "full" }, instances: { dev: { cua: "observe" } } },
        { winvm: { cua: "full" } },
      ),
    ).toEqual([{ kind: "level", iface: "cua", scope: "dev", to: "full" }])
    expect(
      wider(null, {
        winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] },
      }),
    ).toEqual([
      { kind: "folder", scope: null, path: "~/Downloads", op: "read" },
    ])
    expect(
      wider(
        { winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] } },
        {
          winvm: { folders: [{ path: "~/Downloads", ops: ["read", "write"] }] },
        },
      ),
    ).toEqual([
      { kind: "folder", scope: null, path: "~/Downloads", op: "write" },
    ])
  })

  test("a lower or equal level, or less folder access, doesn't", () => {
    expect(
      wider({ winvm: { mcp: "full" } }, { winvm: { mcp: "interact" } }),
    ).toEqual([])
    expect(
      wider(
        { winvm: { mcp: "interact" } },
        { winvm: { mcp: "interact" }, instances: { dev: { mcp: "interact" } } },
      ),
    ).toEqual([])
    expect(
      wider(
        {
          winvm: { folders: [{ path: "~/Downloads", ops: ["read", "write"] }] },
        },
        { winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] } },
      ),
    ).toEqual([])
    expect(wider({ winvm: { mcp: "full" } }, null)).toEqual([])
  })

  test("the confirmation names winvm and the change", () => {
    expect(
      confirmReason([
        { kind: "level", iface: "mcp", scope: "dev", to: "interact" },
      ]),
    ).toBe(
      "change winvm’s agent access: give agents Interact access to “dev” through MCP tools",
    )
    expect(
      confirmReason([
        { kind: "folder", scope: null, path: "~/Downloads", op: "write" },
      ]),
    ).toBe("change winvm’s agent access: let agents write to ~/Downloads")
    expect(confirmReason([])).toBeNull()
  })
})

interface Fake {
  file: Json
  applies: { agents: unknown; change: string | null }[]
  refuse: string | null
  picked: string | null
}

let root: ReturnType<typeof createRoot> | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
  delete (window as { __TAURI__?: unknown }).__TAURI__
})
afterAll(() => GlobalRegistrator.unregister())

const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  })

async function render(
  file: Json,
  names: readonly string[] = ["dev", "build"],
): Promise<{ host: HTMLElement; fake: Fake }> {
  const fake: Fake = { file, applies: [], refuse: null, picked: null }
  const invoke = (cmd: string, payload: Record<string, unknown>) => {
    if (cmd === "home_dir") return Promise.resolve(HOME)
    if (cmd === "plugin:dialog|open") return Promise.resolve(fake.picked)
    if (cmd === "agents_apply") {
      const call = payload as { agents: unknown; change: string | null }
      fake.applies.push(call)
      if (fake.refuse !== null) return rejectLikeTauri(fake.refuse)
      fake.file = call.agents as Json
      return Promise.resolve()
    }
    const args = (payload as { args: string[] }).args
    if (args[0] === "settings")
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify(fake.file),
        stderr: "",
      })
    if (args[0] === "agents")
      return Promise.resolve(check(args[1]?.slice("--check=".length) ?? ""))
    return Promise.reject(new Error(`unexpected ${cmd}`))
  }
  Object.assign(window, { __TAURI__: { core: { invoke } } })
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(() => {
    root?.render(<AgentAccess names={names} />)
    return Promise.resolve()
  })
  await flush()
  return { host, fake }
}

const selects = (host: HTMLElement) => [
  ...host.querySelectorAll<HTMLSelectElement>("select"),
]

async function choose(select: HTMLSelectElement | undefined, value: string) {
  if (select === undefined) throw new Error("missing select")
  await act(() => {
    select.value = value
    select.dispatchEvent(new Event("change", { bubbles: true }))
    return Promise.resolve()
  })
  await flush()
}

async function click(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) throw new Error("missing control")
  await act(() => {
    el.click()
    return Promise.resolve()
  })
  await flush()
}

describe("the AI agents section", () => {
  test("shows every VM off, with each VM's transfer folder", async () => {
    const { host } = await render(null)
    expect(selects(host).map((s) => s.value)).toEqual([
      "off",
      "off",
      "inherit",
      "inherit",
      "inherit",
      "inherit",
    ])
    expect(host.textContent).toContain("Default (Off)")
    expect(host.textContent).toContain("~/winvm-transfer/dev")
    expect(host.textContent).toContain("~/winvm-transfer/build")
  })

  test("widening asks to confirm, with the change named", async () => {
    const { host, fake } = await render(null)
    await choose(selects(host)[0], "interact")
    expect(fake.applies).toEqual([
      {
        agents: { winvm: { mcp: "interact" } },
        change:
          "change winvm’s agent access: give agents Interact access to every VM through MCP tools",
      },
    ])
    expect(selects(host)[0]?.value).toBe("interact")
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved.")
  })

  test("narrowing never asks", async () => {
    const { host, fake } = await render({
      winvm: { mcp: "full" },
      instances: { dev: { cua: "interact" } },
    })
    await choose(selects(host)[0], "observe")
    await choose(selects(host)[3], "off")
    expect(fake.applies.map((a) => a.change)).toEqual([null, null])
    expect(fake.file).toEqual({
      winvm: { mcp: "observe" },
      instances: { dev: { cua: "off" } },
    })
  })

  test("a failed confirmation writes nothing and puts the control back", async () => {
    const { host, fake } = await render(null)
    fake.refuse = "you cancelled, so nothing changed"
    await choose(selects(host)[2], "full")
    expect(fake.applies).toHaveLength(1)
    expect(fake.file).toBeNull()
    expect(selects(host)[2]?.value).toBe("inherit")
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "you cancelled, so nothing changed",
    )
  })

  test("adds a picked folder read-only, then asks before allowing write", async () => {
    const { host, fake } = await render(null)
    fake.picked = `${HOME}/Downloads`
    await click(
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Add Folder…",
      ),
    )
    expect(fake.file).toEqual({
      winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] },
    })
    expect(fake.applies[0]?.change).toBe(
      "change winvm’s agent access: let agents read ~/Downloads",
    )
    const write = [...host.querySelectorAll("label")].find(
      (l) => l.textContent === "Write",
    )
    await click(write?.querySelector("input"))
    expect(fake.applies[1]?.change).toBe(
      "change winvm’s agent access: let agents write to ~/Downloads",
    )
    await click(host.querySelector('[aria-label="Remove ~/Downloads"]'))
    expect(fake.applies[2]?.change).toBeNull()
    expect(fake.file).toBeNull()
  })

  test("refuses a folder that's always off-limits, and says why", async () => {
    const { host, fake } = await render(null)
    fake.picked = `${HOME}/.ssh`
    await click(
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Add Folder…",
      ),
    )
    expect(fake.applies).toEqual([])
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Agents can’t be given ~/.ssh: hidden files and folders are always off-limits to agents",
    )
  })

  test("a policy winvm can't use is shown as everything off, with a way out", async () => {
    const { host, fake } = await render({
      winvm: { folders: [{ path: "~/Library/Keychains", ops: ["read"] }] },
    })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "every agent is off",
    )
    await click(
      [...host.querySelectorAll("button")].find(
        (b) => b.textContent === "Turn Every Agent Off",
      ),
    )
    expect(fake.applies).toEqual([{ agents: null, change: null }])
    expect(selects(host)[0]?.value).toBe("off")
  })
})
