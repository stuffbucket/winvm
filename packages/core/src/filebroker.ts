import { once } from "node:events"
import { connect, type Socket } from "node:net"
import { resolve } from "node:path"

import { KEEPER_PROTOCOL } from "./keeper"
import { keeperDir } from "./kept"
import type { Paths } from "./paths"

const FILES_SOCKET = "files.sock"

export const filesSocket = (p: Paths): string =>
  resolve(keeperDir(p), FILES_SOCKET)

export type FileKind = "file" | "dir" | "symlink" | "other"

export interface Entry {
  readonly name: string
  readonly kind: FileKind
  readonly size: number
  readonly links: number
}

export interface Listing {
  readonly entries: readonly Entry[]
  readonly truncated: boolean
}

export interface Stat {
  readonly kind: FileKind
  readonly size: number
  readonly links: number
}

export interface Target {
  readonly socket: string
  readonly root: string
  readonly path: string
  readonly signal?: AbortSignal
}

export interface Download {
  readonly size: number
  readonly body: AsyncIterable<Uint8Array>
}

export type ErrorCode =
  | "refused"
  | "not-found"
  | "exists"
  | "bad-request"
  | "io"
  | "busy"
  | "no-broker"
  | "lost"
  | "broken"

export class FileBrokerError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = "FileBrokerError"
    this.code = code
  }
}

type Answer = Readonly<Record<string, unknown>>

const CODES: readonly ErrorCode[] = [
  "refused",
  "not-found",
  "exists",
  "bad-request",
  "io",
  "busy",
]

const isCode = (v: unknown): v is ErrorCode =>
  typeof v === "string" && (CODES as readonly string[]).includes(v)

const DROPPED: readonly (string | undefined)[] = ["ECONNRESET", "EPIPE"]

function dropped(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (DROPPED.includes(code))
    return new FileBrokerError(
      "lost",
      `the file broker's connection dropped mid-copy (${String(code)})`,
    )
  return error instanceof Error ? error : new Error(String(error))
}

class Wire {
  private buffer: Buffer = Buffer.alloc(0)
  private readonly socket: Socket
  private readonly chunks: AsyncIterator<Buffer>
  private readonly ended: Promise<never>

  constructor(socket: Socket) {
    this.socket = socket
    this.chunks = socket[Symbol.asyncIterator]() as AsyncIterator<Buffer>
    this.ended = new Promise<never>((_, fail) => {
      socket.once("error", (error) => {
        fail(dropped(error))
      })
      socket.once("close", () => {
        fail(
          new FileBrokerError(
            "lost",
            "the file broker closed the connection mid-copy",
          ),
        )
      })
    })
    this.ended.catch(() => undefined)
  }

  private async more(): Promise<boolean> {
    const next = await this.chunks.next().catch((error: unknown) => {
      throw dropped(error)
    })
    if (next.done === true) return false
    this.buffer =
      this.buffer.length === 0
        ? next.value
        : Buffer.concat([this.buffer, next.value])
    return true
  }

  async line(): Promise<Answer> {
    for (;;) {
      const end = this.buffer.indexOf(10)
      if (end >= 0) {
        const text = this.buffer.subarray(0, end).toString("utf8")
        this.buffer = this.buffer.subarray(end + 1)
        try {
          return JSON.parse(text) as Answer
        } catch {
          throw new FileBrokerError("broken", `the file broker sent ${text}`)
        }
      }
      if (!(await this.more()))
        throw new FileBrokerError(
          "lost",
          "the file broker closed the connection early",
        )
    }
  }

  async *bytes(size: number): AsyncGenerator<Uint8Array> {
    let left = size
    while (left > 0) {
      if (this.buffer.length === 0 && !(await this.more()))
        throw new FileBrokerError(
          "lost",
          `the file broker stopped after ${String(size - left)} of ${String(size)} bytes`,
        )
      const take = Math.min(left, this.buffer.length)
      const chunk = this.buffer.subarray(0, take)
      this.buffer = this.buffer.subarray(take)
      left -= take
      yield chunk
    }
  }

  async send(bytes: Uint8Array | string): Promise<void> {
    if (!this.socket.write(bytes))
      await Promise.race([once(this.socket, "drain"), this.ended])
  }

  close(): void {
    this.socket.destroy()
  }
}

function refusal(answer: Answer): FileBrokerError | null {
  if (answer.ok === true) return null
  const error =
    typeof answer.error === "string" ? answer.error : JSON.stringify(answer)
  return new FileBrokerError(
    isCode(answer.code) ? answer.code : "broken",
    error,
  )
}

async function open(
  t: Target,
  header: Readonly<Record<string, unknown>>,
): Promise<Wire> {
  t.signal?.throwIfAborted()
  const socket = connect(t.socket)
  const wire = new Wire(socket)
  const abort = (): void => {
    socket.destroy(t.signal?.reason as Error | undefined)
  }
  t.signal?.addEventListener("abort", abort, { once: true })
  socket.once("close", () => t.signal?.removeEventListener("abort", abort))
  try {
    await once(socket, "connect")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ECONNREFUSED")
      throw new FileBrokerError(
        "no-broker",
        `${t.socket}: this VM's keeper has no file broker; it needs keeper protocol ${String(KEEPER_PROTOCOL)} or newer, so stop and start the VM`,
      )
    throw error
  }
  await wire.send(
    `${JSON.stringify({ protocol: KEEPER_PROTOCOL, ...header, root: t.root, path: t.path })}\n`,
  )
  return wire
}

async function ask(t: Target, op: "list" | "mkdir" | "stat"): Promise<Answer> {
  const wire = await open(t, { op })
  try {
    const answer = await wire.line()
    const refused = refusal(answer)
    if (refused !== null) throw refused
    return answer
  } finally {
    wire.close()
  }
}

export async function readFile(t: Target): Promise<Download> {
  const wire = await open(t, { op: "read" })
  let head: Answer
  try {
    head = await wire.line()
  } catch (error) {
    wire.close()
    throw error
  }
  const refused = refusal(head)
  if (refused !== null || typeof head.size !== "number") {
    wire.close()
    throw refused ?? new FileBrokerError("broken", "read gave no size")
  }
  const size = head.size
  async function* body(): AsyncGenerator<Uint8Array> {
    try {
      yield* wire.bytes(size)
      const trailer = await wire.line()
      const failed = refusal(trailer)
      if (failed !== null) throw failed
    } finally {
      wire.close()
    }
  }
  return { size, body: body() }
}

type Source =
  | Uint8Array
  | AsyncIterable<Uint8Array>
  | Iterable<Uint8Array>
  | ReadableStream<Uint8Array>

async function* chunksOf(source: Source): AsyncGenerator<Uint8Array> {
  if (source instanceof Uint8Array) {
    yield source
    return
  }
  yield* source as AsyncIterable<Uint8Array>
}

export async function writeFile(
  t: Target,
  source: Source,
  size: number,
): Promise<{ readonly size: number }> {
  if (!Number.isSafeInteger(size) || size < 0)
    throw new FileBrokerError(
      "bad-request",
      `size ${String(size)} isn't a byte count`,
    )
  const wire = await open(t, { op: "write", size })
  try {
    const ready = await wire.line()
    const refused = refusal(ready)
    if (refused !== null) throw refused
    let total = 0
    let held: Uint8Array | null = null
    for await (const chunk of chunksOf(source)) {
      if (chunk.length === 0) continue
      total += chunk.length
      if (total > size)
        throw new FileBrokerError(
          "bad-request",
          `the source has more than the ${String(size)} bytes announced`,
        )
      if (held !== null) await wire.send(held)
      held = chunk
    }
    if (total < size)
      throw new FileBrokerError(
        "bad-request",
        `the source ended after ${String(total)} of ${String(size)} bytes`,
      )
    if (held !== null) await wire.send(held)
    const done = await wire.line()
    const failed = refusal(done)
    if (failed !== null) throw failed
    return { size }
  } finally {
    wire.close()
  }
}

export async function list(t: Target): Promise<Listing> {
  const answer = await ask(t, "list")
  return {
    entries: (answer.entries ?? []) as Entry[],
    truncated: answer.truncated === true,
  }
}

export async function mkdir(t: Target): Promise<void> {
  await ask(t, "mkdir")
}

export async function stat(t: Target): Promise<Stat> {
  const answer = await ask(t, "stat")
  return {
    kind: answer.kind as FileKind,
    size: Number(answer.size),
    links: Number(answer.links ?? 1),
  }
}
