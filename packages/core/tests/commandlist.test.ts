import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { COMMANDS } from "../src/commands"

const CLI = resolve(import.meta.dir, "../../../apps/cli/src/winvm.ts")

describe("COMMANDS", () => {
  it("names exactly the commands the CLI dispatches", () => {
    const dispatched = [
      ...readFileSync(CLI, "utf8").matchAll(/^ {2}case "([^"]+)":/gm),
    ].flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
    expect([...COMMANDS].sort()).toEqual([...new Set(dispatched)].sort())
  })
})
