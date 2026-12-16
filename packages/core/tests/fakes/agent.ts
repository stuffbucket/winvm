import type { Server, Socket } from "node:net"
import { createServer } from "node:net"

export type Handler = (
  req: Record<string, unknown>,
) => Record<string, unknown> | null

export class FakeAgent {
  owed: Buffer[] = []
  handler: Handler = () => ({ return: {} })
  readonly files = new Map<string, Buffer>()
  readCeiling = 1_900_000
  syncDelayMs = 0
  readonly reads: number[] = []
  private readonly handles = new Map<
    number,
    { readonly path: string; data: Buffer; pos: number }
  >()
  private nextHandle = 1000
  connections = 0
  readonly path: string
  private readonly server: Server

  constructor(path: string) {
    this.path = path
    this.server = createServer((sock) => {
      this.serve(sock)
    })
  }

  async listen(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(this.path, r))
  }

  async close(): Promise<void> {
    await new Promise<void>((r) =>
      this.server.close(() => {
        r()
      }),
    )
  }

  private file(
    req: Record<string, unknown>,
  ): Record<string, unknown> | null | undefined {
    const a = (req.arguments ?? {}) as Record<string, unknown>
    switch (req.execute) {
      case "guest-file-open": {
        const path = a.path as string
        if (String(a.mode).startsWith("w"))
          this.files.set(path, Buffer.alloc(0))
        const data = this.files.get(path)
        if (data === undefined)
          return { error: { class: "GenericError", desc: "not found" } }
        this.nextHandle += 1
        this.handles.set(this.nextHandle, { path, data, pos: 0 })
        return { return: this.nextHandle }
      }
      case "guest-file-write": {
        const h = this.handles.get(a.handle as number)
        if (h === undefined)
          return { error: { class: "GenericError", desc: "bad handle" } }
        h.data = Buffer.concat([
          h.data,
          Buffer.from(String(a["buf-b64"]), "base64"),
        ])
        this.files.set(h.path, h.data)
        return { return: { count: h.data.length, eof: false } }
      }
      case "guest-file-read": {
        const h = this.handles.get(a.handle as number)
        if (h === undefined)
          return { error: { class: "GenericError", desc: "bad handle" } }
        const count = a.count as number
        this.reads.push(count)
        const bytes = h.data.subarray(h.pos, h.pos + count)
        h.pos += bytes.length
        if (count > this.readCeiling) return null
        return {
          return: {
            count: bytes.length,
            "buf-b64": bytes.toString("base64"),
            eof: h.pos >= h.data.length,
          },
        }
      }
      case "guest-file-seek": {
        const h = this.handles.get(a.handle as number)
        if (h === undefined || a.whence !== "set")
          return { error: { class: "GenericError", desc: "bad seek" } }
        h.pos = a.offset as number
        return { return: { position: h.pos, eof: h.pos >= h.data.length } }
      }
      case "guest-file-close":
        this.handles.delete(a.handle as number)
        return { return: {} }
      default:
        return undefined
    }
  }

  private serve(sock: Socket): void {
    this.connections += 1
    let open = true
    sock.on("close", () => {
      open = false
    })
    sock.on("error", () => undefined)
    const send = (b: Buffer): void => {
      if (open) sock.write(b)
      else this.owed.push(b)
    }
    for (const b of this.owed.splice(0)) sock.write(b)
    let buf = Buffer.alloc(0)
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        const ff = buf.lastIndexOf(0xff)
        if (ff >= 0) buf = buf.subarray(ff + 1)
        const nl = buf.indexOf(0x0a)
        if (nl < 0) return
        const req = JSON.parse(buf.subarray(0, nl).toString("utf8")) as Record<
          string,
          unknown
        >
        buf = buf.subarray(nl + 1)
        if (req.execute === "guest-sync-delimited") {
          const id = (req.arguments as { id: number }).id
          const synced = Buffer.concat([
            Buffer.from([0xff]),
            Buffer.from(`${JSON.stringify({ return: id })}\n`),
          ])
          if (this.syncDelayMs === 0) send(synced)
          else
            setTimeout(() => {
              send(synced)
            }, this.syncDelayMs)
          continue
        }
        const fileReply = this.file(req)
        if (fileReply !== undefined) {
          if (fileReply !== null)
            send(Buffer.from(`${JSON.stringify(fileReply)}\n`))
          continue
        }
        const reply = this.handler(req)
        if (reply === null) {
          const late = Buffer.from(
            `${JSON.stringify({ return: `late reply to ${String(req.execute)}` })}\n`,
          )
          if (open)
            sock.once("close", () => {
              send(late)
            })
          else send(late)
          continue
        }
        const bytes = Buffer.from(`${JSON.stringify(reply)}\n`)
        for (let off = 0; off < bytes.length; off += 7)
          send(bytes.subarray(off, off + 7))
      }
    })
  }
}
