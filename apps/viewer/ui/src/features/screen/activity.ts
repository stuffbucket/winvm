import { MS_PER_SECOND } from "../../constants"

const WATCHER_TICK_SECONDS = 15
export const INPUT_NOTE_MS = WATCHER_TICK_SECONDS * MS_PER_SECOND

export class InputNotes {
  private lastMs: number | null = null
  private readonly send: () => void

  constructor(send: () => void) {
    this.send = send
  }

  seen(nowMs: number): void {
    if (this.lastMs !== null && nowMs - this.lastMs < INPUT_NOTE_MS) return
    this.lastMs = nowMs
    this.send()
  }
}
