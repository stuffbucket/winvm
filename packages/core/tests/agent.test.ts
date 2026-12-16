import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { resolve, win32 } from "node:path"

import { AgentClient, AgentError, writeToken } from "../src/agent"
import {
  destination,
  execResult,
  execTimeoutMs,
  formatListing,
  getTree,
  putTree,
  TIMED_OUT,
} from "../src/agentcmds"
import {
  ensureState,
  forwardedPorts,
  hostfwdRule,
  readState,
} from "../src/agentfwd"
import { parseArgs } from "../src/args"
import {
  AGENT_VERSION,
  CPU_WINDOW_MS,
  CpuMeter,
  cpuTimes,
  type DirEntry,
  type DirListing,
  DisplayHost,
  EXEC_KEEP,
  freshEnv,
  isWithin,
  launcherArgv,
  normalizeDir,
  parseLauncherPid,
  parseRecycled,
  parseRegExport,
  parseTasklist,
  recycleFailure,
  recycleScript,
  StreamCapture,
  startAgent,
  taskkillArgv,
  writeUpload,
} from "../src/guestagent"
import type { Paths } from "../src/paths"
import { FakeAgent } from "./fakes/agent"

let dir: string
let tokenFile: string
let server: ReturnType<typeof startAgent>
let client: AgentClient
const TOKEN = "t0k3n-for-tests"
const SLOW_HOST_MS = 300_000

beforeAll(() => {
  dir = mkdtempSync(resolve(tmpdir(), "winvm-agent-"))
  tokenFile = resolve(dir, "token")
  writeFileSync(tokenFile, `${TOKEN}\n`)
  server = startAgent({
    port: 0,
    hostname: "127.0.0.1",
    tokenFile,
    allowFrom: ["127.0.0.1", "::1"],
  })
  client = new AgentClient(`http://127.0.0.1:${String(server.port)}`, TOKEN)
})
afterAll(() => {
  server.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe("agent over HTTP", () => {
  it("answers health with its version and the peer address", async () => {
    const h = await client.health()
    expect(h.ok).toBe(true)
    expect(h.version).toBe(AGENT_VERSION)
    expect(h.pid).toBe(process.pid)
    expect(h.from).toContain("127.0.0.1")
  })

  it("refuses a wrong token, and follows the token file when it changes", async () => {
    const bad = new AgentClient(client.base, "nope")
    const err = await bad.health().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AgentError)
    expect((err as AgentError).status).toBe(401)
    writeFileSync(tokenFile, "rotated")
    await Bun.sleep(5)
    expect((await new AgentClient(client.base, "rotated").health()).ok).toBe(
      true,
    )
    expect(
      ((await client.health().catch((e: unknown) => e)) as AgentError).status,
    ).toBe(401)
    writeFileSync(tokenFile, TOKEN)
  })

  it("refuses everything while there is no token", async () => {
    writeFileSync(tokenFile, "")
    expect(
      ((await client.health().catch((e: unknown) => e)) as AgentError).status,
    ).toBe(401)
    writeFileSync(tokenFile, TOKEN)
  })

  it(
    "execs argv with cwd, env and stdin, returning code and both streams",
    async () => {
      const r = await client.exec(
        ["sh", "-c", 'echo "$X:$(pwd)"; cat; echo err >&2; exit 3'],
        {
          cwd: dir,
          env: { X: "hello" },
          stdin: "piped",
        },
      )
      expect(r.code).toBe(3)
      expect(r.stdout).toBe(`hello:${realpathSync(dir)}\npiped`)
      expect(r.stderr).toBe("err\n")
      expect(r.timedOut).toBe(false)
    },
    SLOW_HOST_MS,
  )

  it(
    "kills a command when its caller cancels",
    async () => {
      const pidFile = resolve(dir, "cancelled.pid")
      const childFile = resolve(dir, "cancelled-child.pid")
      const controller = new AbortController()
      const running = client.exec(
        [
          "sh",
          "-c",
          `echo $$ > ${JSON.stringify(pidFile)}; sleep 600 & echo $! > ${JSON.stringify(childFile)}; wait`,
        ],
        { timeoutMs: 60_000, signal: controller.signal },
      )
      const caught = running.then(
        () => null,
        (error: unknown) => error,
      )
      for (
        let turn = 0;
        turn < 100 && (!existsSync(pidFile) || !existsSync(childFile));
        turn += 1
      )
        await Bun.sleep(10)
      const pids = [pidFile, childFile].map((file) =>
        Number(readFileSync(file, "utf8").trim()),
      )
      expect(pids.every(Number.isInteger)).toBe(true)
      controller.abort()
      expect(await caught).toBeInstanceOf(Error)
      for (let turn = 0; turn < 100; turn += 1) {
        const alive = pids.some((pid) => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        })
        if (!alive) break
        await Bun.sleep(10)
      }
      for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow()
    },
    SLOW_HOST_MS,
  )

  it("kills the complete Windows process tree", () => {
    expect(taskkillArgv(4242)).toEqual([
      "C:\\Windows\\System32\\taskkill.exe",
      "/t",
      "/f",
      "/pid",
      "4242",
    ])
  })

  it(
    "kills a command that overruns its timeout",
    async () => {
      const r = await client.exec(["sleep", "600"], { timeoutMs: 200 })
      expect(r.timedOut).toBe(true)
      expect(r.code).not.toBe(0)
    },
    SLOW_HOST_MS,
  )

  it("turns off Bun's idle timeout, so only the request's own deadline applies", async () => {
    const seen: unknown[] = []
    const real = globalThis.fetch
    const spy = spyOn(globalThis, "fetch").mockImplementation(((
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      seen.push((init as { timeout?: unknown } | undefined)?.timeout)
      return real(input, init)
    }) as typeof fetch)
    try {
      await client.health()
      await client.exec(["true"])
      await client.pwsh("1").catch(() => undefined)
    } finally {
      spy.mockRestore()
    }
    expect(seen).toEqual([false, false, false])
  })

  it(
    "puts and gets binary files, creating directories",
    async () => {
      const bytes = new Uint8Array(3 * 1024 * 1024)
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 7) & 0xff
      const target = resolve(dir, "sub", "deep", "blob.bin")
      expect((await client.put(target, bytes)).bytes).toBe(bytes.length)
      expect(
        Buffer.compare(
          Buffer.from(await client.get(target)),
          Buffer.from(bytes),
        ),
      ).toBe(0)
      const out = resolve(dir, "back.bin")
      expect(await client.getFile(target, out)).toBe(bytes.length)
      const err = (await client
        .get(resolve(dir, "missing"))
        .catch((e: unknown) => e)) as AgentError
      expect(err.status).toBe(404)
    },
    SLOW_HOST_MS,
  )

  it(
    "launches detached, lists and kills",
    async () => {
      const { pid } = await client.launch(["sleep", "600"])
      expect(pid).toBeGreaterThan(0)
      expect((await client.procs()).some((p) => p.pid === pid)).toBe(true)
      await client.kill(pid)
      const alive = async (): Promise<boolean> =>
        (await client.procs()).some(
          (p) => p.pid === pid && !p.name.includes("defunct"),
        )
      while (await alive()) await Bun.sleep(50)
    },
    SLOW_HOST_MS,
  )

  it(
    "reports a missing program as an error, not a hang",
    async () => {
      const err = (await client
        .exec(["/no/such/program"])
        .catch((e: unknown) => e)) as AgentError
      expect(err.status).toBe(500)
    },
    SLOW_HOST_MS,
  )

  it("reports memory and the system drive's space without starting anything", async () => {
    const s = await client.stats()
    expect(s.memory.total).toBeGreaterThan(0)
    expect(s.memory.available).toBeGreaterThan(0)
    expect(s.memory.available).toBeLessThanOrEqual(s.memory.total)
    expect(s.disk?.path).toBe("/")
    expect(s.disk?.free).toBeLessThanOrEqual(s.disk?.total ?? 0)
    await Bun.sleep(CPU_WINDOW_MS + 50)
    const cpu = (await client.stats()).cpu
    expect(cpu).toBeGreaterThanOrEqual(0)
    expect(cpu).toBeLessThanOrEqual(1)
  })
})

describe("reliable file copies", () => {
  const brokenBody = (): ReadableStream<Uint8Array> => {
    let chunks = 0
    return new ReadableStream({
      pull(c) {
        if (chunks++ === 0) c.enqueue(new TextEncoder().encode("partial"))
        else c.error(new Error("connection lost"))
      },
    })
  }

  it("preserves a guest destination and removes the partial upload after a body error", async () => {
    const root = resolve(dir, "broken-upload")
    mkdirSync(root)
    const target = resolve(root, "file.bin")
    writeFileSync(target, "keep me")
    const request = new Request("http://test.invalid/file", {
      method: "PUT",
      body: brokenBody(),
    })
    await expect(writeUpload(target, request)).rejects.toThrow(
      "connection lost",
    )
    expect(readFileSync(target, "utf8")).toBe("keep me")
    expect(readdirSync(root)).toEqual(["file.bin"])
  })

  it("preserves a host destination and removes the partial download after a body error", async () => {
    const root = resolve(dir, "broken-download")
    mkdirSync(root)
    const target = resolve(root, "file.bin")
    writeFileSync(target, "keep me")
    const spy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(brokenBody()),
    )
    try {
      await expect(client.getFile("C:\\file.bin", target)).rejects.toThrow(
        "connection lost",
      )
      expect(readFileSync(target, "utf8")).toBe("keep me")
      expect(readdirSync(root)).toEqual(["file.bin"])
    } finally {
      spy.mockRestore()
    }
  })

  it("streams a guest file with the size the guest announces, and refuses one without", async () => {
    const spy = spyOn(globalThis, "fetch")
    try {
      spy.mockResolvedValueOnce(
        new Response("hello", { headers: { "content-length": "5" } }),
      )
      const got = await client.stream("C:\\a.txt")
      expect(got.size).toBe(5)
      expect(await new Response(got.body).text()).toBe("hello")
      spy.mockResolvedValueOnce(new Response(brokenBody()))
      await expect(client.stream("C:\\b.txt")).rejects.toThrow(
        "didn't say how big C:\\b.txt is",
      )
    } finally {
      spy.mockRestore()
    }
  })

  it("copies zero bytes without hanging, creates host parents, and replaces only on success", async () => {
    const source = resolve(dir, "empty-source")
    await client.put(source, "")
    const target = resolve(dir, "new-host-parent", "empty.bin")
    expect(await client.getFile(source, target)).toBe(0)
    expect(statSync(target).size).toBe(0)
    await client.put(source, "complete")
    expect(await client.getFile(source, target)).toBe(8)
    expect(readFileSync(target, "utf8")).toBe("complete")
    expect(readdirSync(resolve(dir, "new-host-parent"))).toEqual(["empty.bin"])
  })

  it("reports an output error without hanging or leaving a sibling partial file", async () => {
    const root = resolve(dir, "output-error")
    mkdirSync(root)
    const target = resolve(root, "taken-folder")
    mkdirSync(target)
    const spy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("complete"),
    )
    try {
      await expect(client.getFile("C:\\file.bin", target)).rejects.toThrow()
      expect(statSync(target).isDirectory()).toBe(true)
      expect(readdirSync(root)).toEqual(["taken-folder"])
    } finally {
      spy.mockRestore()
    }
  })
})

const treeListing = (
  path: string,
  entries: readonly DirEntry[] = [],
): DirListing => ({
  path,
  entries,
  total: entries.length,
  parent: null,
  places: [],
})
const treeEntry = (name: string, dir = false): DirEntry => ({
  name,
  dir,
  size: dir ? null : 1,
  modified: null,
  hidden: false,
})

function treeWriter() {
  const folders = new Set(["C:\\"])
  const puts: string[] = []
  return {
    folders,
    puts,
    mkdir(path: string) {
      if (folders.has(path))
        return Promise.reject(new AgentError("already exists", 409, "exists"))
      if (!folders.has(win32.dirname(path)))
        return Promise.reject(new AgentError("missing parent", 404, "notfound"))
      folders.add(path)
      return Promise.resolve({ path })
    },
    list(path: string) {
      if (!folders.has(path))
        return Promise.reject(new AgentError("not a folder", 400, "notdir"))
      return Promise.resolve(treeListing(path))
    },
    putFile(src: string, dest: string) {
      puts.push(dest)
      return Promise.resolve({ bytes: statSync(src).size, ms: 0 })
    },
  }
}

describe("recursive file copies", () => {
  it("uploads empty roots and nested empty folders, including into missing parents or an existing folder", async () => {
    const root = resolve(dir, "upload-tree")
    mkdirSync(resolve(root, "empty"), { recursive: true })
    writeFileSync(resolve(root, ".hidden.txt"), "data")
    const c = treeWriter()
    expect(await putTree(c, root, "C:\\parent\\copy")).toEqual({
      files: 1,
      bytes: 4,
    })
    expect([...c.folders]).toContain("C:\\parent\\copy\\empty")
    expect(c.puts).toEqual(["C:\\parent\\copy\\.hidden.txt"])
    expect(
      await putTree(c, resolve(root, "empty"), "C:\\parent\\copy"),
    ).toEqual({ files: 0, bytes: 0 })
  })

  it("refuses host symlinks instead of reading outside the selected tree", async () => {
    const root = resolve(dir, "upload-links")
    mkdirSync(root)
    symlinkSync(resolve(dir, "upload-tree"), resolve(root, "outside"))
    await expect(putTree(treeWriter(), root, "C:\\copy")).rejects.toThrow(
      "symbolic link or junction",
    )
  })

  it("rejects Mac names which would become Windows paths or reserved names", async () => {
    for (const [i, name] of [
      "sub\\escape.txt",
      "NUL.txt",
      "file:stream",
      "trailing.",
    ].entries()) {
      const root = resolve(dir, `bad-upload-name-${String(i)}`)
      mkdirSync(root)
      writeFileSync(resolve(root, name), "x")
      const c = treeWriter()
      await expect(putTree(c, root, "C:\\copy")).rejects.toThrow(
        "not a name Windows takes",
      )
      expect(c.puts).toEqual([])
    }
  })

  it("downloads empty folders as well as file contents", async () => {
    const root = resolve(dir, "download-tree")
    const got = await getTree(
      {
        list: (path) => Promise.resolve(treeListing(path ?? "")),
        getFile: (_from, to) => {
          writeFileSync(to, "x")
          return Promise.resolve(1)
        },
      },
      treeListing("C:\\copy", [
        treeEntry("empty", true),
        treeEntry("file.txt"),
      ]),
      root,
    )
    expect(got).toEqual({ files: 1, bytes: 1 })
    expect(statSync(resolve(root, "empty")).isDirectory()).toBe(true)
    expect(readFileSync(resolve(root, "file.txt"), "utf8")).toBe("x")
  })

  it("stops a flat folder download between files when cancelled", async () => {
    const controller = new AbortController()
    const fetched: string[] = []
    const listing = treeListing("C:\\copy", [
      treeEntry("one.txt"),
      treeEntry("two.txt"),
      treeEntry("three.txt"),
    ])
    await expect(
      getTree(
        {
          list: (path) => Promise.resolve(treeListing(path ?? "")),
          getFile: (from) => {
            fetched.push(from)
            controller.abort()
            return Promise.resolve(1)
          },
        },
        listing,
        resolve(dir, "cancelled-tree"),
        { signal: controller.signal },
      ),
    ).rejects.toThrow()
    expect(fetched).toEqual(["C:\\copy\\one.txt"])
  })

  it("rejects traversal names, links, and truncated listings before downloading", async () => {
    const c = {
      list: (path: string) => Promise.resolve(treeListing(path)),
      getFile: () => Promise.reject(new Error("must not download")),
    }
    for (const name of ["..", "../outside", "nested\\outside"]) {
      await expect(
        getTree(
          c,
          treeListing("C:\\copy", [treeEntry(name)]),
          resolve(dir, "unsafe-tree"),
        ),
      ).rejects.toThrow("unsafe file name")
    }
    await expect(
      getTree(
        c,
        treeListing("C:\\copy", [
          { ...treeEntry("junction", true), link: true },
        ]),
        resolve(dir, "unsafe-tree"),
      ),
    ).rejects.toThrow("symbolic link or junction")
    await expect(
      getTree(
        c,
        { ...treeListing("C:\\copy"), total: 100_001 },
        resolve(dir, "unsafe-tree"),
      ),
    ).rejects.toThrow("more than")
  })

  it("refuses an existing host directory symlink instead of exporting outside the destination", async () => {
    const outside = resolve(dir, "outside-export")
    mkdirSync(outside)
    const target = resolve(dir, "linked-export")
    symlinkSync(outside, target)
    await expect(
      getTree(
        {
          list: () => Promise.resolve(treeListing("C:\\copy")),
          getFile: () => Promise.resolve(0),
        },
        treeListing("C:\\copy"),
        target,
      ),
    ).rejects.toThrow("cannot copy into a symbolic link")
    expect(readdirSync(outside)).toEqual([])
  })

  it("bounds recursion when an older agent does not mark a junction", async () => {
    let asks = 0
    const loop = treeListing("C:\\copy", [treeEntry("loop", true)])
    const c = {
      list: () => {
        asks++
        return Promise.resolve(loop)
      },
      getFile: () => Promise.resolve(0),
    }
    await expect(
      getTree(c, loop, resolve(dir, "bounded-tree")),
    ).rejects.toThrow("deeper than 64")
    expect(asks).toBeLessThan(100)
  })
})

describe("the display helper, kept running", () => {
  const fake = (): string => {
    const f = resolve(dir, "fake-display.ts")
    writeFileSync(
      f,
      `let buf = ""
for await (const c of Bun.stdin.stream()) {
  buf += new TextDecoder().decode(c)
  for (let nl = buf.indexOf("\\n"); nl >= 0; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    if (line === "die") process.exit(1)
    if (line !== "hang") console.log(JSON.stringify({ words: line.split(" "), pid: process.pid }))
  }
}`,
    )
    return f
  }

  it(
    "answers requests in order from one process",
    async () => {
      const host = new DisplayHost([process.execPath, fake()])
      try {
        const [a, b] = await Promise.all([
          host.call(["set", "1920", "1200", "2000", "200"], 10_000),
          host.call(["get"], 10_000),
        ])
        const ja = JSON.parse(a) as { words: string[]; pid: number }
        const jb = JSON.parse(b) as { words: string[]; pid: number }
        expect(ja.words).toEqual(["set", "1920", "1200", "2000", "200"])
        expect(jb.words).toEqual(["get"])
        expect(ja.pid).toBe(jb.pid)
      } finally {
        host.stop()
      }
    },
    SLOW_HOST_MS,
  )

  it(
    "stops a helper that does not answer, and starts a fresh one for the next request",
    async () => {
      const host = new DisplayHost([process.execPath, fake()])
      try {
        const first = JSON.parse(await host.call(["get"], 10_000)) as {
          pid: number
        }
        expect(
          await host.call(["hang"], 300).catch((e: unknown) => String(e)),
        ).toContain("did not answer")
        const next = JSON.parse(await host.call(["get"], 10_000)) as {
          pid: number
        }
        expect(next.pid).not.toBe(first.pid)
        expect(
          await host.call(["die"], 10_000).catch((e: unknown) => String(e)),
        ).toContain("exited")
        expect(
          (JSON.parse(await host.call(["get"], 10_000)) as { words: string[] })
            .words,
        ).toEqual(["get"])
      } finally {
        host.stop()
      }
    },
    SLOW_HOST_MS,
  )
})

describe("folder listings", () => {
  let root: string

  beforeAll(() => {
    root = resolve(dir, "listing")
    mkdirSync(resolve(root, "b folder"), { recursive: true })
    mkdirSync(resolve(root, "A folder"))
    writeFileSync(resolve(root, "file10.txt"), "ten")
    writeFileSync(resolve(root, "file2.txt"), "two!")
    writeFileSync(resolve(root, ".hidden"), "")
    symlinkSync(resolve(root, "A folder"), resolve(root, "link to folder"))
    utimesSync(
      resolve(root, "file2.txt"),
      new Date(1_700_000_000_000),
      new Date(1_700_000_000_000),
    )
  })

  it("lists folders first, then files, by name as Explorer orders them, with sizes and times", async () => {
    const l = await client.list(root)
    expect(l.path).toBe(root)
    expect(l.parent).toBe(dir)
    expect(l.entries.map((e) => [e.name, e.dir])).toEqual([
      ["A folder", true],
      ["b folder", true],
      ["link to folder", true],
      ["file2.txt", false],
      ["file10.txt", false],
    ])
    const two = l.entries.find((e) => e.name === "file2.txt")
    expect(two).toEqual({
      name: "file2.txt",
      dir: false,
      size: 4,
      modified: 1_700_000_000_000,
      hidden: false,
    })
    expect(l.entries[0]?.size).toBeNull()
    expect(l.entries.find((e) => e.name === "link to folder")?.link).toBe(true)
    expect(l.total).toBe(5)
  })

  it("leaves hidden entries out unless asked, and marks them", async () => {
    expect(
      (await client.list(root)).entries.some((e) => e.name === ".hidden"),
    ).toBe(false)
    const all = await client.list(root, { hidden: true })
    expect(all.entries.find((e) => e.name === ".hidden")?.hidden).toBe(true)
    expect(all.total).toBe(6)
  })

  it("cuts a big folder at the limit and says how many there are", async () => {
    const l = await client.list(root, { limit: 2 })
    expect(l.entries.map((e) => e.name)).toEqual(["A folder", "b folder"])
    expect(l.total).toBe(5)
  })

  it("lists the Desktop when given no path, with the known folders that exist", async () => {
    const profile = resolve(dir, "profile")
    mkdirSync(resolve(profile, "Desktop"), { recursive: true })
    mkdirSync(resolve(profile, "Documents"))
    const was = process.env.USERPROFILE
    process.env.USERPROFILE = profile
    try {
      const l = await client.list()
      expect(l.path).toBe(resolve(profile, "Desktop"))
      expect(l.places.map((p) => [p.kind, p.path])).toEqual([
        ["desktop", resolve(profile, "Desktop")],
        ["documents", resolve(profile, "Documents")],
        ["home", profile],
        ["drive", "/"],
      ])
      expect(l.places.find((p) => p.kind === "home")?.name).toBe("profile")
    } finally {
      if (was === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = was
    }
  })

  it("normalizes the path, and a drive's root has no parent", async () => {
    expect((await client.list(`${root}/b folder/..`)).path).toBe(root)
    expect((await client.list("/")).parent).toBeNull()
    expect(normalizeDir(`${root}/./b folder`)).toBe(resolve(root, "b folder"))
  })

  it("says why a folder could not be listed: missing, not a folder, access denied", async () => {
    const code = async (path: string): Promise<[number, string | null]> => {
      const e = (await client.list(path).catch((x: unknown) => x)) as AgentError
      return [e.status, e.code]
    }
    expect(await code(resolve(root, "nope"))).toEqual([404, "notfound"])
    expect(await code(resolve(root, "file2.txt"))).toEqual([400, "notdir"])
    const locked = resolve(dir, "locked")
    mkdirSync(locked, { mode: 0o000 })
    try {
      if (process.getuid?.() !== 0)
        expect(await code(locked)).toEqual([403, "denied"])
    } finally {
      chmodSync(locked, 0o700)
    }
  })

  it("prints a listing as Windows' `dir` lays it out", () => {
    const text = formatListing({
      path: "C:\\Users\\me\\Desktop",
      parent: "C:\\Users\\me",
      entries: [
        {
          name: "Projects",
          dir: true,
          size: null,
          modified: null,
          hidden: false,
        },
        {
          name: "notes.txt",
          dir: false,
          size: 12_345,
          modified: null,
          hidden: false,
        },
      ],
      total: 3,
      places: [],
    }).split("\n")
    expect(text[0]).toBe("C:\\Users\\me\\Desktop")
    expect(text[1]).toEndWith("<DIR>  Projects")
    expect(text[2]).toEndWith("12,345  notes.txt")
    expect(text[3]).toContain("1 more")
  })
})

describe("changing files", () => {
  let root: string
  const at = (...parts: string[]): string => resolve(root, ...parts)
  const code = async (
    p: Promise<unknown>,
  ): Promise<[number, string | null]> => {
    const e = (await p.catch((x: unknown) => x)) as AgentError
    expect(e).toBeInstanceOf(AgentError)
    return [e.status, e.code]
  }

  beforeAll(() => {
    root = resolve(dir, "changing")
    mkdirSync(at("folder", "inner"), { recursive: true })
    writeFileSync(at("folder", "inner", "deep.txt"), "deep")
    writeFileSync(at("folder", "top.txt"), "top")
    writeFileSync(at("taken.txt"), "taken")
  })

  it("makes a folder, but not one that's there or in a folder that isn't", async () => {
    expect(await client.mkdir(at("New folder"))).toEqual({
      path: at("New folder"),
    })
    expect(statSync(at("New folder")).isDirectory()).toBe(true)
    expect(await code(client.mkdir(at("New folder")))).toEqual([409, "exists"])
    expect(await code(client.mkdir(at("nowhere", "New folder")))).toEqual([
      404,
      "notfound",
    ])
    expect(await code(client.mkdir(at("taken.txt", "New folder")))).toEqual([
      400,
      "notdir",
    ])
  })

  it("renames, and changes only the case of a name", async () => {
    writeFileSync(at("a.txt"), "a")
    expect(await client.rename(at("a.txt"), at("b.txt"))).toEqual({
      path: at("b.txt"),
    })
    expect(readFileSync(at("b.txt"), "utf8")).toBe("a")
    await client.rename(at("b.txt"), at("B.txt"))
    expect(readdirSync(root)).toContain("B.txt")
    expect(readdirSync(root)).not.toContain("b.txt")
    rmSync(at("B.txt"))
  })

  it("never renames over something, nor something that isn't there", async () => {
    writeFileSync(at("mine.txt"), "mine")
    expect(await code(client.rename(at("mine.txt"), at("taken.txt")))).toEqual([
      409,
      "exists",
    ])
    expect(readFileSync(at("taken.txt"), "utf8")).toBe("taken")
    expect(
      await code(client.rename(at("ghost.txt"), at("spirit.txt"))),
    ).toEqual([404, "notfound"])
    expect(
      await code(client.rename(at("mine.txt"), at("nowhere", "mine.txt"))),
    ).toEqual([404, "notfound"])
    rmSync(at("mine.txt"))
  })

  it("moves into a folder, but not a folder into itself", async () => {
    writeFileSync(at("moving.txt"), "moving")
    await client.rename(at("moving.txt"), at("folder", "moving.txt"))
    expect(readFileSync(at("folder", "moving.txt"), "utf8")).toBe("moving")
    expect(
      await code(client.rename(at("folder"), at("folder", "inner", "folder"))),
    ).toEqual([400, "into"])
    expect(await client.rename(at("folder"), at("folder"))).toEqual({
      path: at("folder"),
    })
  })

  it("copies a file and a whole folder, and never over something", async () => {
    expect(await client.copy(at("taken.txt"), at("copy.txt"))).toEqual({
      path: at("copy.txt"),
    })
    expect(readFileSync(at("copy.txt"), "utf8")).toBe("taken")
    await client.copy(at("folder"), at("folder copy"))
    expect(readFileSync(at("folder copy", "inner", "deep.txt"), "utf8")).toBe(
      "deep",
    )
    expect(readFileSync(at("folder", "inner", "deep.txt"), "utf8")).toBe("deep")
    expect(await code(client.copy(at("copy.txt"), at("taken.txt")))).toEqual([
      409,
      "exists",
    ])
    expect(
      await code(client.copy(at("folder"), at("folder", "inner", "again"))),
    ).toEqual([400, "into"])
    expect(await code(client.copy(at("ghost"), at("ghost copy")))).toEqual([
      404,
      "notfound",
    ])
  })

  it("deletes for good, files and folders, and nothing when one path is missing", async () => {
    writeFileSync(at("gone.txt"), "")
    mkdirSync(at("gone", "sub"), { recursive: true })
    writeFileSync(at("gone", "sub", "x"), "")
    writeFileSync(at("stays.txt"), "")
    expect(
      await code(
        client.remove([at("stays.txt"), at("ghost")], { recycle: false }),
      ),
    ).toEqual([404, "notfound"])
    expect(readdirSync(root)).toContain("stays.txt")
    expect(
      await client.remove([at("gone.txt"), at("gone")], { recycle: false }),
    ).toEqual({ deleted: 2 })
    expect(readdirSync(root)).not.toContain("gone.txt")
    expect(readdirSync(root)).not.toContain("gone")
    expect(await code(client.remove([], { recycle: false }))).toEqual([
      400,
      "bad",
    ])
    expect(await code(client.remove(["/"], { recycle: false }))).toEqual([
      403,
      "denied",
    ])
  })

  it("has no Recycle Bin outside Windows", async () => {
    expect(await code(client.remove([at("stays.txt")]))).toEqual([
      501,
      "unavailable",
    ])
    expect(readdirSync(root)).toContain("stays.txt")
  })

  it("puts mv and cp into a folder that is there, else at the path given", async () => {
    expect(await destination(client, at("taken.txt"), at("folder"))).toBe(
      at("folder", "taken.txt"),
    )
    expect(await destination(client, at("taken.txt"), `${at("folder")}/`)).toBe(
      at("folder", "taken.txt"),
    )
    expect(await destination(client, at("taken.txt"), at("fresh.txt"))).toBe(
      at("fresh.txt"),
    )
    expect(await destination(client, at("taken.txt"), at("copy.txt"))).toBe(
      at("copy.txt"),
    )
    expect(await destination(client, at("folder"), at("FOLDER"))).toBe(
      at("FOLDER"),
    )
  })
})

describe("the Recycle Bin's PowerShell", () => {
  it("carries every path as base64, so no name can break out of the script", () => {
    const evil = "C:\\it's ‘here’ $(Remove-Item C:\\) `n\".txt"
    const script = recycleScript(["C:\\a.txt", evil])
    expect(script).not.toContain("it's")
    expect(script).not.toContain("Remove-Item")
    expect(script).toContain(Buffer.from(evil, "utf8").toString("base64"))
    expect(script).toContain("SHFileOperation")
    expect(script).toMatch(/\n'@ }\n/)
  })

  it("reads each path's result, and says what a failure means", () => {
    expect(parseRecycled("recycle 0 0\r\nrecycle 1 32\r\n", 2)).toEqual([0, 32])
    expect(parseRecycled("ERROR: Add-Type failed\n", 1)).toEqual([null])
    expect(recycleFailure(0x20, "C:\\x")).toMatchObject({
      code: "busy",
      status: 409,
    })
    expect(recycleFailure(0x7c, "C:\\x")).toMatchObject({
      code: "notfound",
      status: 404,
    })
    expect(recycleFailure(0x5, "C:\\x")).toMatchObject({
      code: "denied",
      status: 403,
    })
    expect(recycleFailure(-1, "C:\\x").message).toContain("cancelled")
    expect(recycleFailure(0x10000, "C:\\x").message).toContain("0x10000")
  })

  it("knows when one path is inside another", () => {
    expect(isWithin("/a/b", "/a/b")).toBe(true)
    expect(isWithin("/a/b", "/a/b/c")).toBe(true)
    expect(isWithin("/a/b", "/a/bc")).toBe(false)
    expect(isWithin("/a/b", "/a")).toBe(false)
  })
})

describe("how busy Windows' processors are", () => {
  const times = (user: number, sys: number, idle: number) => ({
    times: { user, nice: 0, sys, idle, irq: 5 },
  })

  it("adds up every processor's busy and idle time, leaving out interrupts (already in kernel time)", () => {
    expect(cpuTimes([times(10, 5, 85), times(20, 0, 80)])).toEqual({
      busy: 35,
      total: 200,
    })
  })

  it("is the busy share of the time between two readings, null until there are two", () => {
    const m = new CpuMeter()
    expect(m.read({ busy: 100, total: 1000 }, 0)).toBeNull()
    expect(m.read({ busy: 3100, total: 11_000 }, 2500)).toBeCloseTo(0.3)
    expect(m.read({ busy: 3100, total: 21_000 }, 5000)).toBe(0)
  })

  it("gives a reading that comes too soon after the last the figure it already has", () => {
    const m = new CpuMeter()
    m.read({ busy: 0, total: 0 }, 0)
    expect(m.read({ busy: 500, total: 1000 }, 2000)).toBe(0.5)
    expect(m.read({ busy: 510, total: 1010 }, 2000 + CPU_WINDOW_MS - 1)).toBe(
      0.5,
    )
    expect(m.read({ busy: 1500, total: 2000 }, 4000)).toBe(1)
  })
})

describe("exec output, kept to a bound", () => {
  const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

  it("keeps the start and the end of a stream and counts what it left out", () => {
    const c = new StreamCapture({ head: 4, tail: 4 })
    for (const s of ["ab", "cdefgh", "ijklmnopq"]) c.push(bytes(s))
    expect(c.result()).toEqual({
      text: "abcd\n… [9 bytes left out] …\nnopq",
      omitted: 9,
    })
    const ring = new StreamCapture({ head: 0, tail: 4 })
    for (const s of ["abc", "def", "gh"]) ring.push(bytes(s))
    expect(ring.result().text).toBe("\n… [4 bytes left out] …\nefgh")
    ring.push(bytes("123456789"))
    expect(ring.result().text).toBe("\n… [13 bytes left out] …\n6789")
  })

  it("keeps characters whole", () => {
    const e = bytes("é")
    const whole = new StreamCapture({ head: 1, tail: 1 })
    whole.push(e.subarray(0, 1))
    whole.push(e.subarray(1))
    expect(whole.result()).toEqual({ text: "é", omitted: 0 })
    const cut = new StreamCapture({ head: 2, tail: 2 })
    cut.push(bytes("aézzéb"))
    expect(cut.result().text).toBe("a\n… [4 bytes left out] …\nb")
  })

  it(
    "reads a runaway command to its end but returns a bounded part of it",
    async () => {
      const total = 5_000_000
      const r = await client.exec([
        "sh",
        "-c",
        `head -c ${String(total - 3)} /dev/zero | tr '\\0' a; printf END; echo small >&2`,
      ])
      expect(r.code).toBe(0)
      const omitted = total - EXEC_KEEP.head - EXEC_KEEP.tail
      expect(r.omittedBytes).toEqual({ stdout: omitted, stderr: 0 })
      const marker = `\n… [${String(omitted)} bytes left out] …\n`
      expect(r.stdout).toBe(
        `${"a".repeat(EXEC_KEEP.head)}${marker}${"a".repeat(EXEC_KEEP.tail - 3)}END`,
      )
      expect(r.stderr).toBe("small\n")
    },
    SLOW_HOST_MS,
  )

  it("says nothing of left-out bytes when nothing was", async () => {
    const r = await client.exec(["sh", "-c", "echo hi"])
    expect(r.omittedBytes).toBeUndefined()
  })
})

describe("the environment a command gets", () => {
  const hex = (value: string): string => {
    const pairs = [...Buffer.from(`${value}\0`, "utf16le")].map((b) =>
      b.toString(16).padStart(2, "0"),
    )
    const lines: string[] = []
    for (let i = 0; i < pairs.length; i += 20)
      lines.push(pairs.slice(i, i + 20).join(","))
    return `hex(2):${lines.join(",\\\r\n  ")}`
  }
  const quote = (s: string): string =>
    `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
  const regFile = (
    key: string,
    vars: Readonly<Record<string, string | { readonly expand: string }>>,
  ): Buffer =>
    Buffer.from(
      `\ufeff${[
        "Windows Registry Editor Version 5.00",
        "",
        `[${key}]`,
        ...Object.entries(vars).map(
          ([name, v]) =>
            `${quote(name)}=${typeof v === "string" ? quote(v) : hex(v.expand)}`,
        ),
        `"Count"=dword:00000001`,
        "",
        "",
      ].join("\r\n")}`,
      "utf16le",
    )

  it("reads string and expandable values from reg export, and only those", () => {
    const text = [
      "Windows Registry Editor Version 5.00",
      "",
      "[HKEY_CURRENT_USER\\Environment]",
      '"OneDrive"="C:\\\\Users\\\\A \\"x\\"\\\\OneDrive"',
      '"P"=hex(2):25,00,41,00,\\',
      "  25,00,00,00",
      '"Empty"=hex(2):00,00',
      '"Count"=dword:00000001',
      '@="default"',
      "",
    ].join("\r\n")
    expect(parseRegExport(text)).toEqual([
      { name: "OneDrive", value: 'C:\\Users\\A "x"\\OneDrive', expand: false },
      { name: "P", value: "%A%", expand: true },
      { name: "Empty", value: "", expand: true },
    ])
  })

  it("builds Windows' logon environment: machine, then user, PATH joined, names folded", () => {
    const base = {
      Path: "stale",
      USERPROFILE: "C:\\Users\\A",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\stale",
    }
    const machine = [
      { name: "Path", value: "%SystemRoot%\\system32;", expand: true },
      { name: "TEMP", value: "%SystemRoot%\\TEMP", expand: true },
      { name: "SystemRoot", value: "C:\\Windows", expand: false },
    ]
    const user = [
      { name: "PATH", value: "%USERPROFILE%\\bin", expand: true },
      { name: "TEMP", value: "%USERPROFILE%\\Temp", expand: true },
      { name: "Foo", value: "%Nope%", expand: true },
    ]
    expect(freshEnv(base, machine, user, {}, true)).toEqual({
      PATH: "C:\\Windows\\system32;C:\\Users\\A\\bin",
      USERPROFILE: "C:\\Users\\A",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Users\\A\\Temp",
      Foo: "%Nope%",
    })
    expect(
      freshEnv(base, machine, user, { temp: "D:\\t", path: "only" }, true),
    ).toEqual({
      path: "only",
      USERPROFILE: "C:\\Users\\A",
      SystemRoot: "C:\\Windows",
      temp: "D:\\t",
      Foo: "%Nope%",
    })
  })

  it(
    "reads the registry again for every command, under a request's own env",
    async () => {
      const regDir = mkdtempSync(resolve(tmpdir(), "winvm-reg-"))
      const fake = resolve(regDir, "reg")
      writeFileSync(
        fake,
        `#!/bin/sh\ncase "$2" in\n  HKLM*) cp "${regDir}/machine.reg" "$3" ;;\n  HKCU*) cp "${regDir}/user.reg" "$3" ;;\nesac\n`,
      )
      chmodSync(fake, 0o755)
      const machine = (): void => {
        writeFileSync(
          resolve(regDir, "machine.reg"),
          regFile("HKEY_LOCAL_MACHINE\\SYSTEM\\Environment", {
            Path: { expand: "%WINVM_T_ROOT%\\bin" },
            WINVM_T_ROOT: "/m",
          }),
        )
      }
      const user = (foo: string): void => {
        writeFileSync(
          resolve(regDir, "user.reg"),
          regFile("HKEY_CURRENT_USER\\Environment", {
            WINVM_T_FOO: foo,
            Path: { expand: "%HOME%\\u" },
            WINVM_T_QUOTE: 'a"b\\c',
          }),
        )
      }
      machine()
      user("one")
      process.env.WINVM_REG_EXE = fake
      const reg = startAgent({
        port: 0,
        hostname: "127.0.0.1",
        tokenFile,
        allowFrom: ["127.0.0.1", "::1"],
      })
      delete process.env.WINVM_REG_EXE
      const c = new AgentClient(`http://127.0.0.1:${String(reg.port)}`, TOKEN)
      const show = async (env?: Record<string, string>): Promise<string> =>
        (
          await c.exec(
            [
              "sh",
              "-c",
              'printf "%s|%s|%s|%s" "$WINVM_T_FOO" "$Path" "$WINVM_T_QUOTE" "$HOME"',
            ],
            env === undefined ? {} : { env },
          )
        ).stdout
      const home = process.env.HOME ?? ""
      try {
        expect(await show()).toBe(`one|/m\\bin;${home}\\u|a"b\\c|${home}`)
        user("two")
        expect((await show()).split("|")[0]).toBe("two")
        expect((await show({ WINVM_T_FOO: "mine" })).split("|")[0]).toBe("mine")
        rmSync(resolve(regDir, "machine.reg"))
        expect(await show()).toBe(`|||${home}`)
      } finally {
        reg.stop()
        rmSync(regDir, { recursive: true, force: true })
      }
    },
    SLOW_HOST_MS,
  )
})

describe("parsers", () => {
  it("launches on Windows through the session launcher, hidden, as itself", () => {
    const ris = "C:\\ProgramData\\winvm\\agent\\runinsession.exe"
    const argv = ["powershell.exe", "-NoProfile", "-File", "C:\\a b\\s.ps1"]
    expect(launcherArgv(ris, argv)).toEqual([
      ris,
      "--self",
      "--hidden",
      ...argv,
    ])
    expect(parseLauncherPid("session 1 pid 7984\r\n")).toBe(7984)
    expect(parseLauncherPid("CreateProcess 2\r\n")).toBeNull()
  })

  it("reads tasklist CSV", () => {
    const csv =
      '"System Idle Process","0","Services","0","8 K"\r\n"explorer.exe","3268","Console","1","120,004 K"\r\n'
    expect(parseTasklist(csv)).toEqual([
      { pid: 0, name: "System Idle Process", session: 0 },
      { pid: 3268, name: "explorer.exe", session: 1 },
    ])
  })

  it("finds the agent's forward in `info usernet`", () => {
    const out = [
      "Hub -1 (net0):",
      "  Protocol[State]    FD  Source Address  Port   Dest. Address  Port RecvQ SendQ",
      "  TCP[HOST_FORWARD]  27       127.0.0.1 47123       10.0.2.15  7801     0     0",
      "  TCP[HOST_FORWARD]  28       127.0.0.1  2222       10.0.2.15    22     0     0",
      "  TCP[ESTABLISHED]  220       10.0.2.15 60455 199.232.210.172    80     0     0",
    ].join("\r\n")
    expect(forwardedPorts(out)).toEqual([47123])
    expect(hostfwdRule(47123)).toBe("tcp:127.0.0.1:47123-:7801")
  })
})

describe("winvm exec results", () => {
  const ok = {
    code: 3,
    stdout: "out\n",
    stderr: "err\n",
    ms: 5,
    timedOut: false,
  }

  it("passes a finished command's exit code and streams through", () => {
    expect(execResult(ok, 900_000)).toEqual({
      exitcode: 3,
      stdout: "out\n",
      stderr: "err\n",
    })
  })

  it("keeps what a command killed at its deadline printed, and exits 124", () => {
    const r = execResult(
      {
        ...ok,
        code: 1,
        stdout: "step 1 done\n",
        stderr: "waiting on the mirror",
        timedOut: true,
      },
      60_000,
    )
    expect(r.exitcode).toBe(TIMED_OUT)
    expect(TIMED_OUT).toBe(124)
    expect(r.stdout).toBe("step 1 done\n")
    expect(r.stderr).toBe(
      "waiting on the mirror\n::error::guest command timed out after 60 s and was killed with its process tree\n",
    )
  })

  it("takes --timeout in seconds, 900 by default, and refuses nonsense", () => {
    expect(execTimeoutMs(parseArgs(["--", "cmd"]))).toBe(900_000)
    expect(execTimeoutMs(parseArgs(["--timeout", "1.5", "--", "cmd"]))).toBe(
      1500,
    )
    expect(() =>
      execTimeoutMs(parseArgs(["--timeout", "soon", "--", "cmd"])),
    ).toThrow("--timeout wants seconds")
    expect(() =>
      execTimeoutMs(parseArgs(["--timeout", "0", "--", "cmd"])),
    ).toThrow("--timeout wants seconds")
  })
})

describe("state", () => {
  it("creates a token once and keeps it", () => {
    const p = { dir } as Paths
    const a = ensureState(p)
    expect(a.token).toMatch(/^[0-9a-f]{64}$/)
    expect(ensureState(p).token).toBe(a.token)
    expect(readState(p)?.hostPort).toBeNull()
  })
})

describe("the guest's power button", () => {
  const asset = (file: string): string =>
    readFileSync(resolve(import.meta.dir, "../assets", file), "utf8")

  for (const file of ["provision.ps1", "agent-install.ps1"])
    it(`is set to shut down, on battery and on mains, by ${file}`, () => {
      const script = asset(file)
      for (const line of [
        "powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_BUTTONS PBUTTONACTION 3",
        "powercfg.exe /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS PBUTTONACTION 3",
        "powercfg.exe /setactive SCHEME_CURRENT",
      ])
        expect(script).toContain(line)
      expect(script.indexOf("PBUTTONACTION 3")).toBeLessThan(
        script.indexOf("powercfg.exe /setactive SCHEME_CURRENT"),
      )
    })
})

describe("the agent's token in the guest", () => {
  const TOKEN_PATH = "C:\\ProgramData\\winvm\\agent\\token"
  let qga: FakeAgent
  let steps: string[]
  let exitcode = 0
  beforeAll(async () => {
    qga = new FakeAgent(resolve(dir, "token-qga.sock"))
    qga.handler = (req) => {
      const a = (req.arguments ?? {}) as Record<string, unknown>
      if (req.execute === "guest-exec") {
        const written = qga.files.has(TOKEN_PATH) ? "after" : "before"
        steps.push(
          `exec ${written} the write: ${(a.arg as string[]).join(" ")}`,
        )
        return { return: { pid: 7 } }
      }
      if (req.execute === "guest-exec-status")
        return { return: { exited: true, exitcode, "out-data": "" } }
      return { return: {} }
    }
    await qga.listen()
  })
  afterAll(async () => {
    await qga.close()
  })

  const run = async (): Promise<unknown> => {
    steps = []
    qga.files.clear()
    return await writeToken(qga.path, "s3cret").catch((e: unknown) => e)
  }

  it("locks the directory to Administrators and SYSTEM, and repairs an old token, before writing", async () => {
    exitcode = 0
    expect(await run()).toBeUndefined()
    expect(steps).toHaveLength(1)
    const cmd = steps[0] ?? ""
    expect(cmd).toStartWith("exec before the write: /d /c ")
    expect(cmd).toContain(
      "icacls C:\\ProgramData\\winvm\\agent /inheritance:r /grant:r *S-1-5-32-544:(OI)(CI)F *S-1-5-18:(OI)(CI)F",
    )
    expect(cmd).toContain(
      `if exist ${TOKEN_PATH} (icacls ${TOKEN_PATH} /setowner *S-1-5-32-544 /q && icacls ${TOKEN_PATH} /reset /q)`,
    )
    expect(cmd.indexOf("/inheritance:r")).toBeLessThan(cmd.indexOf("/reset"))
    expect(qga.files.get(TOKEN_PATH)?.toString()).toBe("s3cret")
  })

  it("writes no token when the directory could not be locked", async () => {
    exitcode = 5
    const e = await run()
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toContain("Administrators and SYSTEM")
    expect(qga.files.has(TOKEN_PATH)).toBe(false)
  })

  it("is locked by the installer too, before anything is copied, and every file is reset to it", () => {
    const script = readFileSync(
      resolve(import.meta.dir, "../assets/agent-install.ps1"),
      "utf8",
    )
    const lock = script.indexOf(
      'icacls $Dest /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"',
    )
    expect(lock).toBeGreaterThan(0)
    expect(lock).toBeLessThan(script.indexOf("Copy-Item"))
    expect(script.indexOf('icacls "$Dest\\*" /reset /t /c /q')).toBeGreaterThan(
      script.indexOf('Copy-Item (Join-Path $Source "guestagent.ts")'),
    )
  })
})
