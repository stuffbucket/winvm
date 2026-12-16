import type { MacGrant } from "./agentpolicy"
import * as broker from "./filebroker"
import { KEEPER_PROTOCOL } from "./keeper"
import { keeperHello } from "./kept"
import type { Paths } from "./paths"

export class MacFileError extends Error {}

export interface MacEntry {
  readonly relative: string
  readonly dir: boolean
}

export interface MacFile {
  readonly size: number
  readonly body: ReadableStream<Uint8Array>
}

export interface MacFiles {
  list(g: MacGrant): Promise<readonly MacEntry[]>
  read(g: MacGrant): Promise<MacFile>
  mkdir(g: MacGrant): Promise<void>
  write(
    g: MacGrant,
    body: ReadableStream<Uint8Array>,
    size: number,
  ): Promise<number>
}

const MAX_DEPTH = 64
const MAX_ENTRIES = 100_000

const shown = (g: MacGrant): string =>
  g.relative === "" ? g.root : `${g.root}/${g.relative}`

const below = (relative: string, name: string): string =>
  relative === "" || name === "" ? relative + name : `${relative}/${name}`

type Doing = "look" | "read" | "write"

const AGAIN = "Try the copy again; if the VM stopped too, start it first."

const stopped = (g: MacGrant, doing: Doing): string =>
  ({
    look: `The VM's keeper stopped while winvm looked at ${shown(g)} on the Mac. ${AGAIN}`,
    read: `The VM's keeper stopped while sending ${shown(g)} from the Mac. Windows has no partial copy of it, since a file only takes its name there once it arrives whole; files copied before it are in place. ${AGAIN}`,
    write: `The VM's keeper stopped while saving ${shown(g)} on the Mac. Nothing was left half-written: a file only takes its name once it arrives whole, and the keeper deletes the unfinished temporary file when it next starts. Files copied before it are in place. ${AGAIN}`,
  })[doing]

function refusal(g: MacGrant, error: unknown, doing: Doing): unknown {
  if (!(error instanceof broker.FileBrokerError)) return error
  if (error.code === "not-found")
    return new MacFileError(`${shown(g)} doesn't exist on the Mac`)
  if (error.code === "lost") return new MacFileError(stopped(g, doing))
  return new MacFileError(`${shown(g)}: ${error.message}`)
}

function plain(path: string, kind: broker.FileKind, links: number): void {
  if (kind === "symlink")
    throw new MacFileError(`${path} is a symbolic link; links aren't copied`)
  if (kind === "other")
    throw new MacFileError(`${path} isn't a regular file or folder`)
  if (kind === "file" && links > 1)
    throw new MacFileError(`${path} has other hard links; it isn't copied`)
}

function streamOf(
  g: MacGrant,
  source: AsyncIterable<Uint8Array>,
): ReadableStream<Uint8Array> {
  const chunks = source[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next().catch((error: unknown) => {
        throw refusal(g, error, "read")
      })
      if (next.done === true) controller.close()
      else controller.enqueue(next.value)
    },
    async cancel() {
      await chunks.return?.()
    },
  })
}

export function brokerFiles(socket: string, signal?: AbortSignal): MacFiles {
  const target = (g: MacGrant, relative = g.relative): broker.Target => ({
    socket,
    root: g.rule,
    path: relative,
    ...(signal === undefined ? {} : { signal }),
  })
  const guarded = async <T>(
    g: MacGrant,
    doing: Doing,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await work()
    } catch (error) {
      throw refusal(g, error, doing)
    }
  }
  const list = async (g: MacGrant): Promise<readonly MacEntry[]> => {
    const top = await broker.stat(target(g))
    plain(shown(g), top.kind, top.links)
    const out: MacEntry[] = [{ relative: "", dir: top.kind === "dir" }]
    const walk = async (relative: string, depth: number): Promise<void> => {
      const path = below(shown(g), relative)
      if (depth > MAX_DEPTH)
        throw new MacFileError(
          `${shown(g)} is deeper than ${String(MAX_DEPTH)} folders`,
        )
      const l = await broker.list(target(g, below(g.relative, relative)))
      if (l.truncated)
        throw new MacFileError(`${path} holds too many entries to copy`)
      for (const e of l.entries) {
        const child = below(relative, e.name)
        plain(below(shown(g), child), e.kind, e.links)
        out.push({ relative: child, dir: e.kind === "dir" })
        if (out.length > MAX_ENTRIES)
          throw new MacFileError(
            `${shown(g)} holds more than ${String(MAX_ENTRIES)} entries`,
          )
        if (e.kind === "dir") await walk(child, depth + 1)
      }
    }
    if (top.kind === "dir") await walk("", 0)
    return out
  }
  return {
    list: async (g) => await guarded(g, "look", async () => await list(g)),
    read: async (g) =>
      await guarded(g, "read", async () => {
        const got = await broker.readFile(target(g))
        return { size: got.size, body: streamOf(g, got.body) }
      }),
    mkdir: async (g) => {
      await guarded(g, "look", async () => {
        await broker.mkdir(target(g))
      })
    },
    write: async (g, body, size) =>
      await guarded(
        g,
        "write",
        async () => (await broker.writeFile(target(g), body, size)).size,
      ),
  }
}

export async function keeperFiles(
  name: string,
  p: Paths,
  signal?: AbortSignal,
): Promise<MacFiles> {
  const hello = await keeperHello(p)
  if (hello === null)
    throw new MacFileError(
      `the keeper for "${name}" isn't answering, so Mac files can't be copied; start the VM with winvm start -i ${name}`,
    )
  if (hello.protocol < KEEPER_PROTOCOL)
    throw new MacFileError(
      `the keeper running for "${name}" speaks protocol ${String(hello.protocol)}, older than this winvm's ${String(KEEPER_PROTOCOL)}, so it can't copy Mac files; stop and start the VM "${name}" to update its keeper, then copy again`,
    )
  return brokerFiles(broker.filesSocket(p), signal)
}
