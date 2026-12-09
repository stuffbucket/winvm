import type { GuestGeometry, Size, Timers } from "@winvm/displayfit"
import { sameGeometry, sameSize } from "@winvm/displayfit"

export type ResizePhase = "settled" | "resizing"

export interface Settled {
  readonly size: Size | null
  readonly ms: number | null
  readonly timedOut: boolean
}

export interface LiveResizeOptions {
  request(geometry: GuestGeometry): Promise<void>
  onPhase(phase: ResizePhase, settled: Settled | null): void
  readonly timers?: Timers
  readonly now?: () => number
  readonly idleMs?: number
  readonly settleMs?: number
}

const DEFAULT_IDLE_MS = 120
const DEFAULT_SETTLE_MS = 1500

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => {
    clearTimeout(t as ReturnType<typeof setTimeout>)
  },
}

export class LiveResize {
  private live = false
  private wanted: GuestGeometry | null = null
  private drawn: Size | null = null
  private asked: GuestGeometry | null = null
  private inFlight = false
  private again = false
  private phase: ResizePhase = "settled"
  private endedAt: number | null = null
  private still: unknown = null
  private settleTimer: unknown = null
  private readonly o: LiveResizeOptions
  private readonly timers: Timers
  private readonly now: () => number

  constructor(o: LiveResizeOptions) {
    this.o = o
    this.timers = o.timers ?? realTimers
    this.now = o.now ?? (() => performance.now())
  }

  get resizing(): boolean {
    return this.phase === "resizing"
  }

  want(geometry: GuestGeometry): void {
    this.wanted = geometry
    if (!this.live) this.endedAt = this.now()
    this.clearStill()
    if (
      !this.inFlight &&
      sameGeometry(geometry, this.asked) &&
      sameSize(geometry, this.drawn)
    ) {
      if (!this.live) this.settle(false)
      return
    }
    this.enter()
    if (this.live) return
    this.still = this.timers.set(() => {
      this.flush()
    }, this.o.idleMs ?? DEFAULT_IDLE_MS)
  }

  liveStart(): void {
    this.live = true
    this.endedAt = null
  }

  liveEnd(): void {
    this.live = false
    this.endedAt = this.now()
    if (this.phase !== "resizing") return
    this.armSettle()
    this.flush()
  }

  drawnAt(size: Size): void {
    this.drawn = size
    this.maybeSettle()
  }

  reset(): void {
    this.asked = null
    this.drawn = null
  }

  flush(): void {
    this.clearStill()
    const geometry = this.wanted
    if (geometry === null) return
    if (this.inFlight) {
      this.again = true
      return
    }
    if (sameGeometry(geometry, this.asked)) {
      this.maybeSettle()
      return
    }
    this.asked = geometry
    this.inFlight = true
    this.armSettle()
    this.o
      .request(geometry)
      .catch(() => undefined)
      .finally(() => {
        this.inFlight = false
        if (this.again) {
          this.again = false
          this.flush()
        } else this.maybeSettle()
      })
  }

  cancel(): void {
    this.clearStill()
    if (this.settleTimer !== null) this.timers.clear(this.settleTimer)
    this.settleTimer = null
  }

  private maybeSettle(): void {
    if (this.phase !== "resizing" || this.live) return
    if (
      sameSize(this.drawn, this.asked) &&
      sameGeometry(this.asked, this.wanted)
    )
      this.settle(false)
  }

  private enter(): void {
    if (this.phase === "resizing") return
    this.phase = "resizing"
    this.o.onPhase("resizing", null)
  }

  private settle(timedOut: boolean): void {
    if (this.settleTimer !== null) this.timers.clear(this.settleTimer)
    this.settleTimer = null
    if (this.phase === "settled") return
    this.phase = "settled"
    const ms = this.endedAt === null ? null : this.now() - this.endedAt
    this.o.onPhase("settled", { size: this.drawn, ms, timedOut })
  }

  private armSettle(): void {
    if (this.settleTimer !== null) this.timers.clear(this.settleTimer)
    this.settleTimer = this.timers.set(() => {
      this.settleTimer = null
      if (!this.live && this.phase === "resizing") this.settle(true)
    }, this.o.settleMs ?? DEFAULT_SETTLE_MS)
  }

  private clearStill(): void {
    if (this.still !== null) this.timers.clear(this.still)
    this.still = null
  }
}
