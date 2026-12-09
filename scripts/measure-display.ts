import { connect, type Socket } from "node:net"

import { setDesktopSizeMessage, vncAuthResponse } from "@winvm/core/desktopsize"
import { setGuestScale, setGuestSize } from "@winvm/core/guestdisplay"
import { pathsFor, readMeta } from "@winvm/core/paths"
import { passwordFor, vncPort } from "@winvm/core/vnc"

const MILLISECONDS_PER_SECOND = 1000
const BUCKETS_PER_SECOND = 10
const BUCKET_MS = MILLISECONDS_PER_SECOND / BUCKETS_PER_SECOND
const QUIET_MS = MILLISECONDS_PER_SECOND
const VNC_READY_MS = 1.5 * MILLISECONDS_PER_SECOND
const LONGEST_REPAINT_MS = 15 * MILLISECONDS_PER_SECOND
const AREA_DECIMALS = 2
const SCREEN_COUNT_DECIMALS = 1
const USAGE_EXIT_CODE = 2

const RFB = {
  versionBytes: 12,
  securityTypesCountBytes: 1,
  securityNone: 1,
  securityVnc: 2,
  authenticationChallengeBytes: 16,
  authenticationResultBytes: 4,
  authenticationOk: 0,
  sharedClient: 1,
  serverInitBytes: 24,
  serverWidthOffset: 0,
  serverHeightOffset: 2,
  serverBitsPerPixelOffset: 4,
  serverNameLengthOffset: 20,
  bitsPerByte: 8,
  defaultBitsPerPixel: 32,
  setEncodings: 2,
  setEncodingsHeaderBytes: 4,
  encodingBytes: 4,
  encodingCountOffset: 2,
  framebufferUpdateRequest: 3,
  updateRequestBytes: 10,
  updateRequestIncrementalOffset: 1,
  updateRequestWidthOffset: 6,
  updateRequestHeightOffset: 8,
  framebufferUpdate: 0,
  framebufferUpdateHeaderBytes: 3,
  rectangleCountOffset: 1,
  rectangleHeaderBytes: 12,
  rectangleWidthOffset: 4,
  rectangleHeightOffset: 6,
  rectangleEncodingOffset: 8,
  rawEncoding: 0,
  desktopSizeEncoding: -223,
  extendedDesktopSizeEncoding: -308,
  extendedLayoutHeaderBytes: 4,
  screenCountOffset: 0,
  screenLayoutBytes: 16,
  screenIdOffset: 0,
  screenFlagsOffset: 12,
  setColorMapEntries: 1,
  colorMapHeaderBytes: 5,
  colorMapCountOffset: 3,
  colorMapEntryBytes: 6,
  bell: 2,
  serverCutText: 3,
  cutTextHeaderBytes: 7,
  cutTextLengthOffset: 3,
} as const

const MEASURED_ENCODINGS = [
  RFB.rawEncoding,
  RFB.desktopSizeEncoding,
  RFB.extendedDesktopSizeEncoding,
] as const

function setEncodingsMessage(encodings: readonly number[]): Buffer {
  const message = Buffer.alloc(
    RFB.setEncodingsHeaderBytes + RFB.encodingBytes * encodings.length,
  )
  message[0] = RFB.setEncodings
  message.writeUInt16BE(encodings.length, RFB.encodingCountOffset)
  for (const [index, encoding] of encodings.entries())
    message.writeInt32BE(
      encoding,
      RFB.setEncodingsHeaderBytes + RFB.encodingBytes * index,
    )
  return message
}

function updateRequest(
  width: number,
  height: number,
  incremental: boolean,
): Buffer {
  const message = Buffer.alloc(RFB.updateRequestBytes)
  message[0] = RFB.framebufferUpdateRequest
  message[RFB.updateRequestIncrementalOffset] = incremental ? 1 : 0
  message.writeUInt16BE(width, RFB.updateRequestWidthOffset)
  message.writeUInt16BE(height, RFB.updateRequestHeightOffset)
  return message
}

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
  private bytesPerPixel = RFB.defaultBitsPerPixel / RFB.bitsPerByte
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
    await this.need(RFB.versionBytes)
    this.sock.write("RFB 003.008\n")
    const count = (await this.need(RFB.securityTypesCountBytes))[0] ?? 0
    const types = [...(await this.need(count))]
    if (types.includes(RFB.securityVnc) && password !== null) {
      this.sock.write(Buffer.from([RFB.securityVnc]))
      const challenge = await this.need(RFB.authenticationChallengeBytes)
      this.sock.write(vncAuthResponse(password, challenge))
    } else this.sock.write(Buffer.from([RFB.securityNone]))
    const authentication = await this.need(RFB.authenticationResultBytes)
    if (authentication.readUInt32BE(0) !== RFB.authenticationOk)
      throw new Error("VNC auth failed")
    this.sock.write(Buffer.from([RFB.sharedClient]))
    const init = await this.need(RFB.serverInitBytes)
    this.width = init.readUInt16BE(RFB.serverWidthOffset)
    this.height = init.readUInt16BE(RFB.serverHeightOffset)
    this.bytesPerPixel =
      (init[RFB.serverBitsPerPixelOffset] ?? RFB.defaultBitsPerPixel) /
      RFB.bitsPerByte
    await this.need(init.readUInt32BE(RFB.serverNameLengthOffset))
    this.sock.write(setEncodingsMessage(MEASURED_ENCODINGS))
    this.ask(false)
    void this.read()
  }

  private ask(incremental: boolean): void {
    this.sock.write(updateRequest(this.width, this.height, incremental))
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
        if (type === RFB.framebufferUpdate) {
          const header = await this.need(RFB.framebufferUpdateHeaderBytes)
          const rectangles = header.readUInt16BE(RFB.rectangleCountOffset)
          for (let i = 0; i < rectangles; i += 1) {
            const rectangle = await this.need(RFB.rectangleHeaderBytes)
            const width = rectangle.readUInt16BE(RFB.rectangleWidthOffset)
            const height = rectangle.readUInt16BE(RFB.rectangleHeightOffset)
            const encoding = rectangle.readInt32BE(RFB.rectangleEncodingOffset)
            if (encoding === RFB.rawEncoding) {
              await this.need(width * height * this.bytesPerPixel)
              this.bucket().area += width * height
            } else if (
              encoding === RFB.desktopSizeEncoding ||
              encoding === RFB.extendedDesktopSizeEncoding
            ) {
              if (encoding === RFB.extendedDesktopSizeEncoding) {
                const extended = await this.need(RFB.extendedLayoutHeaderBytes)
                const screens = extended[RFB.screenCountOffset] ?? 0
                const layout = await this.need(RFB.screenLayoutBytes * screens)
                if (screens > 0) {
                  this.screenId = layout.readUInt32BE(RFB.screenIdOffset)
                  this.screenFlags = layout.readUInt32BE(RFB.screenFlagsOffset)
                }
              }
              if (
                width > 0 &&
                height > 0 &&
                (width !== this.width || height !== this.height)
              ) {
                this.width = width
                this.height = height
                this.bucket().sizes.push(`${String(width)}x${String(height)}`)
              }
            } else throw new Error(`encoding ${String(encoding)}`)
          }
          this.ask(true)
        } else if (type === RFB.setColorMapEntries) {
          const header = await this.need(RFB.colorMapHeaderBytes)
          const entries = header.readUInt16BE(RFB.colorMapCountOffset)
          await this.need(RFB.colorMapEntryBytes * entries)
        } else if (type === RFB.serverCutText) {
          const header = await this.need(RFB.cutTextHeaderBytes)
          await this.need(header.readUInt32BE(RFB.cutTextLengthOffset))
        } else if (type !== RFB.bell) {
          throw new Error(`message ${String(type)}`)
        }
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
    .map(
      (b) => `${String(b.at)}:${(b.area / screenArea).toFixed(AREA_DECIMALS)}`,
    )
    .join(" ")
  console.log(
    `${label}: repainted ${(total / screenArea).toFixed(SCREEN_COUNT_DECIMALS)} screens, ` +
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
  process.exit(USAGE_EXIT_CODE)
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
await Bun.sleep(VNC_READY_MS)
for (const step of steps) {
  w.mark()
  const t0 = performance.now()
  await apply(name, w, step, order)
  const asked = performance.now() - t0
  await quiet(w, LONGEST_REPAINT_MS)
  report(
    `${String(step.width)}x${String(step.height)}@${String(step.scale)}% (${order}, request ${asked.toFixed(0)} ms)`,
    w,
    step.width * step.height,
  )
}
w.close()
