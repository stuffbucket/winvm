import { describe, expect, it } from "bun:test"

import { COMMANDS } from "../src/commands"
import { findEntry, render, styleFor, suggest } from "../src/help"

const WIDTHS = [40, 60, 68, 80, 100]

const widest = (text: string): number =>
  Math.max(...text.split("\n").map((l) => Bun.stringWidth(l)))

describe("help", () => {
  it("has a page for every command the CLI dispatches", () => {
    const missing = [...COMMANDS].filter((c) => findEntry([c]) === null)
    expect(missing).toEqual([])
  })

  it("finds two-word commands either way they are spelled", () => {
    expect(findEntry(["list", "saves"])?.name).toBe("list saves")
    expect(findEntry(["list", "save"])?.name).toBe("list saves")
    expect(findEntry(["unprotect", "save"])?.name).toBe("protect save")
    expect(findEntry(["start", "extra"])?.name).toBe("start")
    expect(findEntry(["nope"])).toBeNull()
  })

  it("never runs past the window", () => {
    for (const width of WIDTHS) {
      const s = { width, color: false }
      expect(widest(render([], false, s) ?? "")).toBeLessThanOrEqual(width)
      expect(widest(render([], true, s) ?? "")).toBeLessThanOrEqual(width)
      for (const c of COMMANDS) {
        const page = render([c], false, s) ?? ""
        expect([c, widest(page)]).toEqual([c, Math.min(widest(page), width)])
      }
    }
  })

  it("keeps the overview short and --all complete", () => {
    const s = { width: 80, color: false }
    const short = render([], false, s) ?? ""
    const all = render([], true, s) ?? ""
    expect(short.split("\n").length).toBeLessThan(70)
    expect(all).toContain("timemachine")
    expect(all).toContain("WINVM_HOME")
    expect(short).toContain("also: ")
  })

  it("colors only a terminal, and honors NO_COLOR and COLUMNS", () => {
    const tty = { isTTY: true, columns: 120 }
    expect(styleFor(tty, {})).toEqual({ width: 100, color: true })
    expect(styleFor(tty, { NO_COLOR: "1" }).color).toBe(false)
    expect(styleFor({ isTTY: false }, { COLUMNS: "60" })).toEqual({
      width: 60,
      color: false,
    })
    expect(styleFor({}, {}).width).toBe(80)
  })

  it("suggests the command that was meant", () => {
    expect(suggest("strat")).toBe("start")
    expect(suggest("snapshto")).toBe("snapshot")
    expect(suggest("xyzzyq")).toBeNull()
    expect(suggest("ls")).toBeNull()
  })
})
