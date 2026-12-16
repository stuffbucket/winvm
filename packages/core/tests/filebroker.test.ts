import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test"
import { once } from "node:events"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { connect } from "node:net"
import { resolve } from "node:path"

import {
  FileBrokerError,
  list,
  mkdir,
  readFile,
  stat,
  type Target,
  writeFile,
} from "../src/filebroker"
import { KEEPER_PROTOCOL, keeperEnv } from "../src/keeper"
import { settingsPath } from "../src/settings"
import { type Broker, brokerUsable, startBroker } from "./fakes/broker"

let base = ""
let broker: Broker | null = null
let socket = ""

const home = (): string => resolve(base, "home")
const transfer = (): string => resolve(home(), "winvm-transfer", "vm1")
const at = (path: string, root = "transfer"): Target => ({
  socket,
  root,
  path,
})

async function collect(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = []
  for await (const chunk of body) parts.push(chunk)
  return Buffer.concat(parts)
}

function* chunked(
  total: number,
  chunk: number,
  seed: number,
): Generator<Uint8Array> {
  for (let sent = 0; sent < total; sent += chunk) {
    const part = new Uint8Array(Math.min(chunk, total - sent))
    for (let i = 0; i < part.length; i++) part[i] = (sent + i + seed) % 251
    yield part
  }
}

const digest = (bytes: Uint8Array): string =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex")

async function failure(work: Promise<unknown>): Promise<FileBrokerError> {
  try {
    await work
  } catch (error) {
    if (error instanceof FileBrokerError) return error
    throw error
  }
  throw new Error("expected a FileBrokerError")
}

describe.skipIf(!brokerUsable)(
  "the keeper's file broker (needs native/keeper built: cargo build)",
  () => {
    beforeAll(async () => {
      base = realpathSync(mkdtempSync("/tmp/wfb-"))
      broker = await startBroker({ home: home(), instance: "vm1" })
      socket = broker.socket
    })

    afterAll(() => {
      broker?.stop()
      if (base.startsWith("/private/tmp/wfb-"))
        rmSync(base, { recursive: true, force: true })
    })

    it("writes, reads back, lists, stats and makes folders", async () => {
      expect(
        await writeFile(at("notes/a.txt"), Buffer.from("hello\n"), 6),
      ).toEqual({ size: 6 })
      expect(readFileSync(resolve(transfer(), "notes/a.txt"), "utf8")).toBe(
        "hello\n",
      )
      const got = await readFile(at("notes/a.txt"))
      expect(got.size).toBe(6)
      expect((await collect(got.body)).toString()).toBe("hello\n")
      expect(await list(at("notes"))).toEqual({
        entries: [{ name: "a.txt", kind: "file", size: 6, links: 1 }],
        truncated: false,
      })
      expect(await stat(at("notes/a.txt"))).toEqual({
        kind: "file",
        size: 6,
        links: 1,
      })
      await mkdir(at("deep/er"))
      expect((await stat(at("deep/er"))).kind).toBe("dir")
    })

    it("streams a large file both ways", async () => {
      const size = 32 * 1024 * 1024 + 7
      const expected = new Bun.CryptoHasher("sha256")
      for (const part of chunked(size, 1 << 20, 3)) expected.update(part)
      await writeFile(at("big.bin"), chunked(size, 1 << 20, 3), size)
      const got = await readFile(at("big.bin"))
      expect(got.size).toBe(size)
      const hasher = new Bun.CryptoHasher("sha256")
      let seen = 0
      for await (const chunk of got.body) {
        hasher.update(chunk)
        seen += chunk.length
      }
      expect(seen).toBe(size)
      expect(hasher.digest("hex")).toBe(expected.digest("hex"))
    })

    it("serves several copies at once", async () => {
      const files = Array.from({ length: 8 }, (_, i) => {
        const bytes = new Uint8Array(200_000).map((_, j) => (i * 31 + j) % 256)
        return { path: `many/${String(i)}.bin`, bytes }
      })
      await Promise.all(
        files.map((f) => writeFile(at(f.path), f.bytes, f.bytes.length)),
      )
      const back = await Promise.all(
        files.map(async (f) =>
          digest(await collect((await readFile(at(f.path))).body)),
        ),
      )
      expect(back).toEqual(files.map((f) => digest(f.bytes)))
    })

    it("surfaces the broker's refusals with their codes", async () => {
      expect((await failure(readFile(at("../x")))).code).toBe("refused")
      expect((await failure(readFile(at("missing.txt")))).code).toBe(
        "not-found",
      )
      expect(
        (await failure(writeFile(at("x.txt", "~/.ssh"), Buffer.from("x"), 1)))
          .code,
      ).toBe("refused")
      expect((await failure(stat(at("x", "/etc")))).code).toBe("refused")
    })

    it("refuses a source that doesn't match its size and leaves nothing", async () => {
      const short = await failure(
        writeFile(at("short.bin"), chunked(10, 4, 0), 20),
      )
      expect(short.code).toBe("bad-request")
      const long = await failure(
        writeFile(at("long.bin"), chunked(30, 4, 0), 20),
      )
      expect(long.code).toBe("bad-request")
      await Bun.sleep(100)
      expect(
        readdirSync(transfer()).filter(
          (n) =>
            n.includes("short") || n.includes("long") || n.endsWith(".part"),
        ),
      ).toEqual([])
    })

    it("hands a slow reader every byte before it closes", async () => {
      const bytes = new Uint8Array(512 * 1024).map((_, i) => i % 253)
      await writeFile(at("slow.bin"), bytes, bytes.length)
      const got = await readFile(at("slow.bin"))
      const parts: Uint8Array[] = []
      for await (const chunk of got.body) {
        parts.push(chunk)
        await Bun.sleep(10)
      }
      expect(digest(Buffer.concat(parts))).toBe(digest(bytes))
    }, 30_000)

    it("lets a client that reads late see every refusal instead of a reset", async () => {
      const late = async (header: string | Uint8Array): Promise<string> => {
        const s = connect(socket)
        let failed = ""
        s.on("error", (e: NodeJS.ErrnoException) => {
          failed = `error ${String(e.code)}`
        })
        await once(s, "connect")
        s.write(header)
        s.pause()
        await Bun.sleep(300)
        if (failed !== "") return failed
        const got = new Promise<string>((done) => {
          let text = ""
          s.on("data", (d: Buffer) => (text += d.toString()))
          s.on("close", () => {
            done(failed === "" ? text : failed)
          })
        })
        s.resume()
        return await got
      }
      const code = (answer: string): unknown =>
        answer.startsWith("{")
          ? (JSON.parse(answer) as { code?: unknown }).code
          : answer
      expect(code(await late(new Uint8Array(100 * 1024).fill(120)))).toBe(
        "bad-request",
      )
      const held = await Promise.all(
        Array.from({ length: 16 }, async (_, i) => {
          const s = connect(socket)
          s.write(
            `${JSON.stringify({ protocol: KEEPER_PROTOCOL, op: "write", root: "transfer", path: `held${String(i)}`, size: 1 })}\n`,
          )
          await once(s, "data")
          return s
        }),
      )
      try {
        expect(
          code(
            await late(
              `${JSON.stringify({ protocol: KEEPER_PROTOCOL, op: "stat", root: "transfer", path: "" })}\n`,
            ),
          ),
        ).toBe("busy")
      } finally {
        for (const s of held) s.destroy()
      }
    }, 20_000)

    it("stops when its signal aborts", async () => {
      const controller = new AbortController()
      controller.abort(new Error("stopped by the caller"))
      await expect(
        readFile({ ...at("notes/a.txt"), signal: controller.signal }),
      ).rejects.toThrow("stopped by the caller")
    })
  },
)

describe.skipIf(!brokerUsable)("a file broker started by launchd", () => {
  let own = ""

  afterEach(() => {
    if (own.startsWith("/private/tmp/wfb-"))
      rmSync(own, { recursive: true, force: true })
  })

  it("reads the same settings as the CLI from only the environment the CLI hands it", async () => {
    own = realpathSync(mkdtempSync("/tmp/wfb-"))
    const cli = {
      HOME: resolve(own, "home"),
      XDG_CONFIG_HOME: resolve(own, "conf"),
    }
    mkdirSync(resolve(own, "conf", "winvm"), { recursive: true })
    mkdirSync(resolve(own, "home", "Extra"), { recursive: true })
    writeFileSync(
      settingsPath(cli),
      JSON.stringify({
        agents: {
          winvm: { folders: [{ path: "~/Extra", ops: ["read", "write"] }] },
        },
      }),
    )
    const b = await startBroker({
      home: cli.HOME,
      instance: "vm1",
      env: keeperEnv(cli),
    })
    try {
      const t = { socket: b.socket, root: "~/Extra", path: "x.txt" }
      await writeFile(t, Buffer.from("x"), 1)
      expect(readFileSync(resolve(cli.HOME, "Extra", "x.txt"), "utf8")).toBe(
        "x",
      )
    } finally {
      b.stop()
    }
  })
})

describe.skipIf(!brokerUsable)("a file broker that dies mid-copy", () => {
  let own = ""
  let b: Broker | null = null
  const there = (path: string): Target => ({
    socket: b?.socket ?? "",
    root: "transfer",
    path,
  })

  beforeEach(async () => {
    own = realpathSync(mkdtempSync("/tmp/wfb-"))
    b = await startBroker({ home: resolve(own, "home"), instance: "vm1" })
  })

  afterEach(() => {
    b?.stop()
    if (own.startsWith("/private/tmp/wfb-"))
      rmSync(own, { recursive: true, force: true })
  })

  async function failsWithin(
    ms: number,
    work: Promise<unknown>,
  ): Promise<number> {
    const started = Date.now()
    const outcome = await Promise.race([
      work.then(
        () => "finished",
        () => "failed",
      ),
      Bun.sleep(ms).then(() => "hung"),
    ])
    expect(outcome).toBe("failed")
    return Date.now() - started
  }

  it("fails a copy to the Mac instead of waiting for it to drain", async () => {
    const size = 1024 * 1024 * 1024
    async function* killing(): AsyncGenerator<Uint8Array> {
      let sent = 0
      for (const part of chunked(size, 1 << 20, 1)) {
        sent += part.length
        if (sent === 4 << 20) b?.stop()
        await Bun.sleep(20)
        yield part
      }
    }
    expect(
      await failsWithin(5000, writeFile(there("dying.bin"), killing(), size)),
    ).toBeLessThan(5000)
  }, 20_000)

  it("fails a copy from the Mac when the broker stops sending", async () => {
    const size = 16 * 1024 * 1024
    await writeFile(there("whole.bin"), chunked(size, 1 << 20, 2), size)
    const got = await readFile(there("whole.bin"))
    const drain = async (): Promise<void> => {
      let first = true
      for await (const _ of got.body) {
        if (first) b?.stop()
        first = false
        await Bun.sleep(5)
      }
    }
    expect(await failsWithin(5000, drain())).toBeLessThan(5000)
  }, 20_000)
})

it("says when a VM's keeper has no file broker", async () => {
  const error = await failure(
    stat({
      socket: "/tmp/winvm-no-such-dir/files.sock",
      root: "transfer",
      path: "",
    }),
  )
  expect(error.code).toBe("no-broker")
  expect(error.message).toContain("protocol 4")
})
