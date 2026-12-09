import { describe, expect, it } from "bun:test"

import { INPUT_NOTE_MS, InputNotes } from "../ui/src/features/screen/activity"

describe("InputNotes", () => {
  it("reports the first input at once, then at most once per watcher tick", () => {
    let sent = 0
    const notes = new InputNotes(() => {
      sent += 1
    })
    notes.seen(0)
    notes.seen(1)
    notes.seen(INPUT_NOTE_MS - 1)
    expect(sent).toBe(1)
    notes.seen(INPUT_NOTE_MS)
    expect(sent).toBe(2)
  })
})
