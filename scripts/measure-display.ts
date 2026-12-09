import { connect, type Socket } from "node:net"

import { setDesktopSizeMessage, vncAuthResponse } from "@winvm/core/desktopsize"
import { setGuestScale, setGuestSize } from "@winvm/core/guestdisplay"
import { pathsFor, readMeta } from "@winvm/core/paths"
import { passwordFor, vncPort } from "@winvm/core/vnc"

const BUCKET_MS = 100
const QUIET_MS = 1000

interface Bucket {
  readonly at: number
  area: number
  sizes: string[]
}

class Watcher {
  private sock: Socket
  private buf = Buffer.alloc(0)
  private wake: (() => void) | null = null
  private failed: Error | null = null
  width = 0
  height = 0
  private bpp = 4
  private screenId = 0
  private screenFlags = 0
  private started = performance.now()
  readonly buckets: Bucket[] = []

  constructor(port: number) {
    this.sock = connect(port, "127.0.0.1")
    this.sock.on("data", (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d])
      this.wake?.()
    })
    this.sock.on("close", () => {
      this.failed ??= new Error("VNC closed")
      this.wake?.()
    })
  }

  private async need(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      if (this.failed !== null) throw this.failed
      await new Promise<void>((r) => (this.wake = r))
    }
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }

  async open(password: string | null): Promise<void> {
    await this.need(12)
    this.sock.write("RFB 003.008\n")
    const types = [...(await this.need((await this.need(1))[0] ?? 0))]
    if (types.includes(2) && password !== null) {
      this.sock.write(Buffer.from([2]))
      this.sock.write(vncAuthResponse(password, await this.need(16)))
    } else this.sock.write(Buffer.from([1]))
    if ((await this.need(4)).readUInt32BE(0) !== 0)
      throw new Error("VNC auth failed")
    this.sock.write(Buffer.from([1]))
    const init = await this.need(24)
    this.width = init.readUInt16BE(0)
    this.height = init.readUInt16BE(2)
    this.bpp = (init[4] ?? 32) / 8
    await this.need(init.readUInt32BE(20))
    const enc = Buffer.alloc(4 + 4 * 3)
    enc[0] = 2
    enc.writeUInt16BE(3, 2)
    for (const [i, e] of [0, -223, -308].entries())
      enc.writeInt32BE(e, 4 + 4 * i)
    this.sock.write(enc)
    this.ask(false)
    void this.read()
  }

  private ask(incremental: boolean): void {
    const m = Buffer.alloc(10)
    m[0] = 3
    m[1] = incremental ? 1 : 0
    m.writeUInt16BE(this.width, 6)
    m.writeUInt16BE(this.height, 8)
    this.sock.write(m)
  }

  private bucket(): Bucket {
    const at =
      Math.floor((performance.now() - this.started) / BUCKET_MS) * BUCKET_MS
    let b = this.buckets.at(-1)
    if (b?.at !== at) {
      b = { at, area: 0, sizes: [] }
      this.buckets.push(b)
    }
    return b
  }

  mark(): void {
    this.started = performance.now()
    this.buckets.length = 0
  }

  resize(width: number, height: number): void {
    this.sock.write(
      setDesktopSizeMessage(width, height, this.screenId, this.screenFlags),
    )
  }

  private async read(): Promise<void> {
    try {
      for (;;) {
        const type = (await this.need(1))[0]
        if (type === 0) {
          const n = (await this.need(3)).readUInt16BE(1)
          for (let i = 0; i < n; i += 1) {
            const r = await this.need(12)
            const w = r.readUInt16BE(4)
            const h = r.readUInt16BE(6)
            const e = r.readInt32BE(8)
            if (e === 0) {
              await this.need(w * h * this.bpp)
              this.bucket().area += w * h
            } else if (e === -223 || e === -308) {
              if (e === -308) {
                const screens = (await this.need(4))[0] ?? 0
                const layout = await this.need(16 * screens)
                if (screens > 0) {
                  this.screenId = layout.readUInt32BE(0)
                  this.screenFlags = layout.readUInt32BE(12)
                }
              }
              if (w > 0 && h > 0 && (w !== this.width || h !== this.height)) {
                this.width = w
                this.height = h
                this.bucket().sizes.push(`${String(w)}x${String(h)}`)
              }
            } else throw new Error(`encoding ${String(e)}`)
          }
          this.ask(true)
        } else if (type === 1) {
          await this.need(6 * (await this.need(5)).readUInt16BE(3))
        } else if (type === 3) {
          await this.need((await this.need(7)).readUInt32BE(3))
        } else if (type !== 2) throw new Error(`message ${String(type)}`)
      }
    } catch {}
  }

  close(): void {
    this.sock.destroy()
  }
}

interface Step {
  readonly width: number
  readonly height: number
  readonly scale: number
}

function report(label: string, w: Watcher, screenArea: number): void {
  const busy = w.buckets.filter((b) => b.area > 0 || b.sizes.length > 0)
  const total = busy.reduce((a, b) => a + b.area, 0)
  const last = busy.at(-1)?.at ?? 0
  const sizes = busy.flatMap((b) => b.sizes)
  const timeline = busy
    .map((b) => `${String(b.at)}:${(b.area / screenArea).toFixed(2)}`)
    .join(" ")
  console.log(
    `${label}: repainted ${(total / screenArea).toFixed(1)} screens, ` +
      `last change at ${String(last)} ms, sizes ${sizes.join(" -> ") || "none"}`,
  )
  console.log(`  timeline (ms:screens) ${timeline}`)
}

async function quiet(w: Watcher, longestMs: number): Promise<void> {
  const until = performance.now() + longestMs
  for (;;) {
    await Bun.sleep(BUCKET_MS)
    const last = w.buckets.filter((b) => b.area > 0).at(-1)
    const since = performance.now() - (last === undefined ? 0 : last.at)
    if (performance.now() > until) return
    if (
      last !== undefined &&
      performance.now() - (w.buckets[0]?.at ?? 0) > QUIET_MS &&
      since > QUIET_MS
    )
      return
  }
}

async function apply(
  name: string,
  w: Watcher,
  step: Step,
  order: string,
): Promise<void> {
  if (order === "scale-first") {
    await setGuestScale(name, step.scale)
    w.resize(step.width, step.height)
    await setGuestSize(name, step)
  } else {
    w.resize(step.width, step.height)
    await setGuestSize(name, step, { scale: step.scale })
  }
}

const [name, ...rest] = process.argv.slice(2)
if (name === undefined || rest.length === 0) {
  console.error(
    "usage: bun scripts/measure-display.ts <instance> [--order together|scale-first] WxH@scale ...",
  )
  process.exit(2)
}
const orderAt = rest.indexOf("--order")
const order = orderAt < 0 ? "together" : (rest[orderAt + 1] ?? "together")
const specs = rest.filter((_, i) => i !== orderAt && i !== orderAt + 1)
const steps: Step[] = specs.map((s) => {
  const m = /^(\d+)x(\d+)@(\d+)$/.exec(s)
  if (m === null) throw new Error(`not WxH@scale: ${s}`)
  return { width: Number(m[1]), height: Number(m[2]), scale: Number(m[3]) }
})
const meta = readMeta(name)
if (meta === null) throw new Error(`no instance ${name}`)
const w = new Watcher(vncPort(meta.vnc))
await w.open(passwordFor(pathsFor(name)))
await Bun.sleep(1500)
for (const step of steps) {
  w.mark()
  const t0 = performance.now()
  await apply(name, w, step, order)
  const asked = performance.now() - t0
  await quiet(w, 15_000)
  report(
    `${String(step.width)}x${String(step.height)}@${String(step.scale)}% (${order}, request ${asked.toFixed(0)} ms)`,
    w,
    step.width * step.height,
  )
}
w.close()
