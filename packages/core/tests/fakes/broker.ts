import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import { KEEPER_PROTOCOL } from "../../src/keeper"

const KEEPER =
  process.env.WINVM_TEST_KEEPER ??
  resolve(
    import.meta.dir,
    "..",
    "..",
    "..",
    "..",
    "native",
    "keeper",
    "target",
    "debug",
    "winvm-keeper",
  )

function protocolOf(program: string): number {
  if (process.platform !== "darwin" || !existsSync(program)) return 0
  const out = spawnSync(program, ["version"], { encoding: "utf8" }).stdout
  return Number(/protocol (\d+)/.exec(out)?.[1] ?? 0)
}

export const brokerUsable = protocolOf(KEEPER) >= KEEPER_PROTOCOL

export interface Broker {
  readonly socket: string
  stop(): void
}

export async function startBroker(o: {
  readonly home: string
  readonly instance: string
  readonly env?: Readonly<Record<string, string>>
}): Promise<Broker> {
  const dir = resolve(o.home, "winvm-state", "instances", o.instance, "keeper")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    resolve(dir, "spec.json"),
    JSON.stringify({ instance: o.instance, lingerMs: 120_000 }),
  )
  const socket = resolve(dir, "files.sock")
  const child: ChildProcess = spawn(
    KEEPER,
    ["run", "--dir", dir, "--budget-ms", "10000"],
    {
      env: {
        HOME: o.home,
        WINVM_HOME: resolve(o.home, "winvm-state"),
        PATH: "/usr/bin:/bin",
        ...o.env,
      },
      stdio: "ignore",
    },
  )
  const deadline = Date.now() + 5000
  while (!existsSync(socket)) {
    if (Date.now() > deadline) {
      child.kill("SIGKILL")
      throw new Error(`${socket} never appeared`)
    }
    await Bun.sleep(20)
  }
  return { socket, stop: () => child.kill("SIGKILL") }
}
