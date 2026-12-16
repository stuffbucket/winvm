import { afterEach, beforeEach, expect, it } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { type Channel, type Notice, sendNotice } from "../src/notices"

let dir = ""

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "winvm-notices-")))
})

afterEach(() => {
  if (basename(dir).startsWith("winvm-notices-"))
    rmSync(dir, { recursive: true, force: true })
})

const NOTICE: Notice = {
  kind: "agentAccess",
  title: "TEST notice",
  body: "test body",
  target: "settings/agents",
}

function channel(o: Partial<Channel> = {}): Channel {
  return {
    dir: join(dir, "notices"),
    env: { HOME: dir, XDG_CONFIG_HOME: join(dir, "config") },
    answerMs: 200,
    alive: (pid) => pid === 4242,
    sleep: async () => {
      await Promise.resolve()
    },
    ...o,
  }
}

function appRunning(pid = 4242): void {
  mkdirSync(join(dir, "notices"), { recursive: true })
  writeFileSync(join(dir, "notices", "app.json"), JSON.stringify({ pid }))
}

const queued = (): string[] => {
  try {
    return readdirSync(join(dir, "notices", "queue"))
  } catch {
    return []
  }
}

function answering(result: unknown): Channel["sleep"] {
  return async () => {
    for (const name of queued()) {
      if (!name.endsWith(".json")) continue
      const file = join(dir, "notices", "queue", name)
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(NOTICE)
      rmSync(file)
      mkdirSync(join(dir, "notices", "results"), { recursive: true })
      writeFileSync(
        join(dir, "notices", "results", name),
        typeof result === "string" ? result : JSON.stringify(result),
      )
    }
    await Promise.resolve()
  }
}

it("sends nothing when the user turned the kind off", async () => {
  appRunning()
  mkdirSync(join(dir, "config", "winvm"), { recursive: true })
  writeFileSync(
    join(dir, "config", "winvm", "settings.json"),
    JSON.stringify({ "notifications.agentAccess": false }),
  )
  expect(await sendNotice(NOTICE, channel())).toEqual({
    outcome: "off",
    reason: null,
  })
  expect(queued()).toEqual([])
})

it("says no app is running when none says it is, or its process is gone", async () => {
  expect((await sendNotice(NOTICE, channel())).outcome).toBe("no-app")
  appRunning(999)
  expect((await sendNotice(NOTICE, channel())).outcome).toBe("no-app")
  expect(queued()).toEqual([])
})

it("hands the notice to the app in one complete file and returns its answer", async () => {
  appRunning()
  const sent = await sendNotice(
    NOTICE,
    channel({ sleep: answering({ outcome: "shown", reason: null }) }),
  )
  expect(sent).toEqual({ outcome: "shown", reason: null })
  expect(queued()).toEqual([])
  expect(readdirSync(join(dir, "notices", "results"))).toEqual([])
})

it("passes on the app's reason a notice wasn't shown", async () => {
  appRunning()
  const sent = await sendNotice(
    NOTICE,
    channel({ sleep: answering({ outcome: "denied", reason: "blocked" }) }),
  )
  expect(sent).toEqual({ outcome: "denied", reason: "blocked" })
})

it("treats an unreadable answer as a failure", async () => {
  appRunning()
  const sent = await sendNotice(
    NOTICE,
    channel({ sleep: answering({ outcome: "maybe" }) }),
  )
  expect(sent.outcome).toBe("failed")
})

it("takes its notice back when the app doesn't answer in time", async () => {
  appRunning()
  const sent = await sendNotice(NOTICE, channel())
  expect(sent).toEqual({ outcome: "no-answer", reason: null })
  expect(queued()).toEqual([])
})
