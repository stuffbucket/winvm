import { describe, expect, it } from "bun:test"

import type { Size, Timers } from "@winvm/displayfit"

import { FrameSettler } from "../ui/src/features/screen/frame"

class Clock implements Timers {
  now = 0
  private next = 1
  private readonly due = new Map<number, { at: number; fn: () => void }>()

  set(fn: () => void, ms: number): unknown {
    const id = this.next++
    this.due.set(id, { at: this.now + ms, fn })
    return id
  }

  clear(timer: unknown): void {
    this.due.delete(timer as number)
  }

  tick(ms: number): void {
    const end = this.now + ms
    for (;;) {
      const first = [...this.due.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (first === undefined || first[1].at > end) break
      this.due.delete(first[0])
      this.now = first[1].at
      first[1].fn()
    }
    this.now = end
  }
}

const size = (width: number, height: number): Size => ({ width, height })

describe("FrameSettler", () => {
  it("waits until rendering has been quiet for the whole interval", () => {
    const clock = new Clock()
    const drawn: Size[] = []
    const frames = new FrameSettler((s) => drawn.push(s), 150, clock)

    frames.seen(size(1000, 700))
    clock.tick(149)
    frames.seen(size(1100, 750))
    clock.tick(149)
    expect(drawn).toEqual([])
    clock.tick(1)
    expect(drawn).toEqual([size(1100, 750)])
  })

  it("can be cancelled while a frame is still arriving", () => {
    const clock = new Clock()
    const drawn: Size[] = []
    const frames = new FrameSettler((s) => drawn.push(s), 150, clock)
    frames.seen(size(1000, 700))
    frames.cancel()
    clock.tick(150)
    expect(drawn).toEqual([])
  })
})
