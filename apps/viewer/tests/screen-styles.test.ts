import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const UI = resolve(import.meta.dir, "..", "ui", "src")
const STYLES = resolve(UI, "styles")
const css = readdirSync(STYLES)
  .filter((f) => f.endsWith(".css"))
  .map((f) => readFileSync(resolve(STYLES, f), "utf8"))
  .join("\n")

describe("the screen's styles", () => {
  it("has a rule for every screen class the component renders", () => {
    const source = readFileSync(
      resolve(UI, "features", "screen", "Screen.tsx"),
      "utf8",
    )
    const used = [
      ...new Set(source.match(/\bscreen(?:__|--)[a-z-]+[a-z]/g) ?? []),
    ]
    expect(used.length).toBeGreaterThan(5)
    const missing = used.filter(
      (name) => !new RegExp(`\\.${name}(?![a-z-])`).test(css),
    )
    expect(missing).toEqual([])
  })
})
