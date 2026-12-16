import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import { AgentClient } from "../src/agent"
import {
  agentServes,
  type SuperviseHooks,
  superviseLoop,
} from "../src/guestagent"

const AGENT = resolve(import.meta.dir, "..", "src", "guestagent.ts")
const TOKEN = "supervise-test-token"
const SLOW_HOST_MS = 120_000

let dir: string
let tokenFile: string
let logFile: string
let port: number
const children: Bun.Subprocess[] = []

function freePort(): number {
  const s = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(""),
  })
  const p = s.port ?? 0
  void s.stop(true)
  return p
}

function supervisor(
  extra: readonly string[] = [],
  on: number = port,
): Bun.Subprocess {
  const p = Bun.spawn(
    [
      process.execPath,
      AGENT,
      "--supervise",
      "--port",
      String(on),
      "--hostname",
      "127.0.0.1",
      "--token-file",
      tokenFile,
      "--log",
      logFile,
      ...extra,
    ],
    { stdio: ["ignore", "ignore", "ignore"], detached: true },
  )
  children.push(p)
  return p
}

function killGroup(pgid: number): void {
  try {
    process.kill(-pgid, "SIGKILL")
  } catch {}
}

function killAll(): void {
  for (const c of children) killGroup(c.pid)
}

const group = (pgid: number): string[] =>
  Bun.spawnSync(["ps", "-A", "-o", "pgid=,command="])
    .stdout.toString()
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m !== null && Number(m[1]) === pgid)
    .map((m) => m?.[2] ?? "")

async function untilServing(on: number = port): Promise<void> {
  const c = new AgentClient(`http://127.0.0.1:${String(on)}`, TOKEN)
  for (;;) {
    if (
      await c.health(1000).then(
        () => true,
        () => false,
      )
    )
      return
    await Bun.sleep(100)
  }
}

const logLines = (): string[] => {
  try {
    return readFileSync(logFile, "utf8")
      .split("\n")
      .filter((l) => l !== "")
  } catch {
    return []
  }
}

const onSignal = (): void => {
  killAll()
  process.exit(130)
}
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

beforeAll(() => {
  process.on("exit", killAll)
  for (const s of SIGNALS) process.on(s, onSignal)
  dir = mkdtempSync(resolve(tmpdir(), "winvm-supervise-"))
  tokenFile = resolve(dir, "token")
  logFile = resolve(dir, "agent.log")
  writeFileSync(tokenFile, TOKEN)
  port = freePort()
})
afterAll(() => {
  killAll()
  process.off("exit", killAll)
  for (const s of SIGNALS) process.off(s, onSignal)
  rmSync(dir, { recursive: true, force: true })
})

describe("two supervisors on one port", () => {
  it(
    "lets the second exit quietly with one line while the first keeps serving",
    async () => {
      const first = supervisor()
      await untilServing()
      const second = supervisor()
      expect(await second.exited).toBe(0)
      const said = logLines().filter((l) =>
        l.includes(`another agent already serves port ${String(port)}`),
      )
      expect(said).toHaveLength(1)
      expect(first.killed || first.exitCode !== null).toBe(false)
      await untilServing()
    },
    SLOW_HOST_MS,
  )
})

describe("two supervisors started at the same moment", () => {
  it(
    "leaves exactly one tree: the one whose agent bound the port",
    async () => {
      port = freePort()
      writeFileSync(logFile, "")
      const a = supervisor()
      const b = supervisor()
      await untilServing()
      const [loser] = await Promise.race([
        a.exited.then((c) => [a, c] as const),
        b.exited.then((c) => [b, c] as const),
      ])
      const winner = loser === a ? b : a
      expect(loser.exitCode).toBe(0)
      expect(winner.exitCode).toBeNull()
      await untilServing()
    },
    SLOW_HOST_MS,
  )
})

describe("a supervisor that is stopped", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const)
    it(
      `takes its agent and the agent's spawner with it on ${signal}`,
      async () => {
        const on = freePort()
        const sup = supervisor([], on)
        try {
          await untilServing(on)
          while (group(sup.pid).length < 3) await Bun.sleep(100)
          sup.kill(signal)
          await sup.exited
          const deadline = Date.now() + 10_000
          while (group(sup.pid).length > 0 && Date.now() < deadline)
            await Bun.sleep(100)
          expect(group(sup.pid)).toEqual([])
        } finally {
          killGroup(sup.pid)
        }
      },
      SLOW_HOST_MS,
    )
})

describe("agentServes", () => {
  it(
    "is true for an agent, whatever token it is given",
    async () => {
      await untilServing()
      expect(await agentServes(port, TOKEN)).toBe(true)
      expect(await agentServes(port, "some other token")).toBe(true)
    },
    SLOW_HOST_MS,
  )

  it("is false for a listener that never answers, and for nothing at all", async () => {
    const held: unknown[] = []
    const silent = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { open: (s) => void held.push(s), data() {} },
    })
    try {
      expect(await agentServes(silent.port, TOKEN, 200)).toBe(false)
    } finally {
      silent.stop(true)
    }
    expect(await agentServes(freePort(), TOKEN, 200)).toBe(false)
  })

  it("is false for another web server", async () => {
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("hello"),
    })
    try {
      expect(await agentServes(other.port ?? 0, TOKEN, 1000)).toBe(false)
    } finally {
      void other.stop(true)
    }
  })
})

function scripted(
  codes: number[],
  serves: boolean | (() => boolean),
): {
  hooks: SuperviseHooks
  runs: () => number
  log: string[]
  sleeps: number[]
} {
  let now = 0
  let runs = 0
  const log: string[] = []
  const sleeps: number[] = []
  return {
    runs: () => runs,
    log,
    sleeps,
    hooks: {
      run: () => {
        runs++
        now += 100
        return Promise.resolve(codes[Math.min(runs - 1, codes.length - 1)] ?? 0)
      },
      serves: () =>
        Promise.resolve(typeof serves === "function" ? serves() : serves),
      sleep: (ms) => {
        sleeps.push(ms)
        now += ms
        return Promise.resolve()
      },
      now: () => now,
      log: (l) => log.push(l),
    },
  }
}

describe("superviseLoop", () => {
  it("stops after a clean exit", async () => {
    const s = scripted([0], false)
    expect(await superviseLoop(s.hooks, 7801)).toBe(0)
    expect(s.runs()).toBe(1)
  })

  it("starts the agent again after a crash, with growing backoff", async () => {
    const s = scripted([1, 3, 1, 0], false)
    expect(await superviseLoop(s.hooks, 7801)).toBe(0)
    expect(s.runs()).toBe(4)
    expect(s.sleeps).toEqual([2000, 4000, 8000])
    expect(s.log).toEqual([])
  })

  it("exits 0 with one line when another agent already serves the port", async () => {
    const s = scripted([2], true)
    expect(await superviseLoop(s.hooks, 7801)).toBe(0)
    expect(s.runs()).toBe(1)
    expect(s.log).toEqual(["another agent already serves port 7801; exiting"])
  })

  it("waits for a winner that is still starting before deciding", async () => {
    let probes = 0
    const s = scripted([2], () => ++probes >= 3)
    expect(await superviseLoop(s.hooks, 7801)).toBe(0)
    expect(probes).toBe(3)
    expect(s.runs()).toBe(1)
  })

  it("keeps retrying a stale listener with bounded backoff, then gives up once", async () => {
    const s = scripted([2], false)
    expect(await superviseLoop(s.hooks, 7801, { staleLimitMs: 120_000 })).toBe(
      1,
    )
    expect(s.runs()).toBeGreaterThan(2)
    expect(Math.max(...s.sleeps)).toBeLessThanOrEqual(30_000)
    expect(s.log).toHaveLength(1)
    expect(s.log[0]).toContain("port 7801 is held but nothing answers")
  })

  it("restarts after a crash that follows a stale spell, and forgets the spell", async () => {
    const s = scripted([2, 2, 1, 0], false)
    expect(await superviseLoop(s.hooks, 7801, { staleLimitMs: 120_000 })).toBe(
      0,
    )
    expect(s.runs()).toBe(4)
    expect(s.log).toEqual([])
  })
})

describe("agent-install.ps1", () => {
  const ps1 = readFileSync(
    resolve(import.meta.dir, "..", "assets", "agent-install.ps1"),
    "utf8",
  )
  const code = ps1
    .split("\n")
    .map((l) => l.replace(/^\s*#.*$/, ""))
    .join("\n")
    .replace(/"(?:[^"`]|`.)*"|'[^']*'/g, '""')
  const count = (c: string): number => code.split(c).length - 1

  it("has balanced braces, parentheses and brackets", () => {
    expect(count("{")).toBe(count("}"))
    expect(count("(")).toBe(count(")"))
    expect(count("[")).toBe(count("]"))
  })

  it("stops supervisors by command line before the files are replaced, and again before it starts one", () => {
    const sweeps = [...ps1.matchAll(/^\s*Stop-Agent\s*$/gm)].map((m) => m.index)
    expect(sweeps).toHaveLength(2)
    expect(sweeps[0]).toBeLessThan(
      ps1.indexOf('Copy-Item (Join-Path $Source "guestagent.ts")'),
    )
    expect(sweeps[1]).toBeLessThan(ps1.indexOf("& $ris --hidden"))
    expect(sweeps[1]).toBeGreaterThan(ps1.indexOf("Set-ItemProperty"))
    expect(ps1).toContain("Win32_Process")
    expect(ps1).toContain("--supervise")
  })
})
