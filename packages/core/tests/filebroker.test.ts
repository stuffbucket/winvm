import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { resolve } from "node:path"

import {
  FILES_PROTOCOL,
  FileBrokerError,
  list,
  mkdir,
  readFile,
  stat,
  type Target,
  writeFile,
} from "../src/filebroker"

const keeper =
  process.env.WINVM_TEST_KEEPER ??
  resolve(
    import.meta.dir,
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

const usable = protocolOf(keeper) >= FILES_PROTOCOL

let base = ""
let child: ChildProcess | null = null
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

describe.skipIf(!usable)(
  "the keeper's file broker (needs native/keeper built: cargo build)",
  () => {
    beforeAll(async () => {
      base = realpathSync(mkdtempSync("/tmp/wfb-"))
      const dir = resolve(home(), "winvm-state", "instances", "vm1", "keeper")
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        resolve(dir, "spec.json"),
        JSON.stringify({ instance: "vm1", lingerMs: 120_000 }),
      )
      socket = resolve(dir, "files.sock")
      child = spawn(keeper, ["run", "--dir", dir, "--budget-ms", "10000"], {
        env: {
          HOME: home(),
          WINVM_HOME: resolve(home(), "winvm-state"),
          PATH: "/usr/bin:/bin",
        },
        stdio: "ignore",
      })
      const deadline = Date.now() + 5000
      while (!existsSync(socket)) {
        if (Date.now() > deadline) throw new Error("files.sock never appeared")
        await Bun.sleep(20)
      }
    })

    afterAll(() => {
      child?.kill("SIGKILL")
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
        entries: [{ name: "a.txt", kind: "file", size: 6 }],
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

    it("stops when its signal aborts", async () => {
      const controller = new AbortController()
      controller.abort(new Error("stopped by the caller"))
      await expect(
        readFile({ ...at("notes/a.txt"), signal: controller.signal }),
      ).rejects.toThrow("stopped by the caller")
    })
  },
)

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
