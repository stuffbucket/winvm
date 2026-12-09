import type { Size, Timers } from "@winvm/displayfit"

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (timer) => {
    clearTimeout(timer as ReturnType<typeof setTimeout>)
  },
}

export class FrameSettler {
  private timer: unknown = null
  private readonly drawn: (size: Size) => void
  private readonly quietMs: number
  private readonly timers: Timers

  constructor(
    drawn: (size: Size) => void,
    quietMs: number,
    timers: Timers = realTimers,
  ) {
    this.drawn = drawn
    this.quietMs = quietMs
    this.timers = timers
  }

  seen(size: Size): void {
    this.cancel()
    this.timer = this.timers.set(() => {
      this.timer = null
      this.drawn(size)
    }, this.quietMs)
  }

  cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
  }
}
