import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const source = readFileSync(
  resolve(import.meta.dir, "../src-tauri/src/lib.rs"),
  "utf8",
)
const labels = new Map(
  [
    ...source.matchAll(/MenuItem::with_id\(\s*app,\s*"([^"]+)",\s*"([^"]+)"/g),
  ].map((match) => [match[1], match[2]]),
)

describe("native text encoding", () => {
  test.each([
    ["rename-window", "Rename Window…"],
    ["checkpoints", "Checkpoints…"],
    ["check-updates", "Check for Updates…"],
    ["install-cli", "Install Command Line Tool…"],
  ])(
    "%s ends with a Unicode ellipsis, not UTF-8 decoded as Latin-1",
    (id, expected) => {
      expect(labels.get(id)).toBe(expected)
    },
  )

  test("the Files window title has a Unicode em dash", () => {
    expect(source).toContain('.title(format!("Files in Windows — {shown}"))')
  })

  test("native menu labels have no leading padding or corrupted code points", () => {
    expect(labels.size).toBeGreaterThan(0)
    for (const label of labels.values()) {
      expect(label).toBeDefined()
      expect(label).toBe(label?.trim())
      expect(label).not.toMatch(/[\u0080-\u009f\uFFFD]/u)
    }
  })

  test("app-management commands share About's icon gutter before the original separator", () => {
    expect(source).toMatch(
      /app_menu\.insert\(&install, 1\)\?;\s*app_menu\.insert\(&updates, 1\)\?;/,
    )
    expect(source).not.toMatch(/app_menu\.insert_items/)
  })

  test("the application menu opens the core-owned general logs folder", () => {
    expect(source).toContain('"Open Logs in Finder"')
    expect(source).toContain("windows_media::windows_setup_log(app.clone())")
    expect(source).toMatch(
      /app_menu\.insert\(&settings, 4\)\?;\s*app_menu\.insert\(&open_logs, 5\)\?;\s*app_menu\.insert\(&PredefinedMenuItem::separator\(app\)\?, 6\)\?;/,
    )
  })

  test("customizes the standard View menu instead of adding a second one", () => {
    expect(source).toContain("let menu = Menu::default(app)?")
    expect(source).toMatch(
      /\.find\(\|submenu\| submenu\.text\(\)\.is_ok_and\(\|text\| text == "View"\)\)/,
    )
    expect(source).not.toMatch(/Submenu::new\(app,\s*"View"/)
    expect(source).toContain("PredefinedMenuItem::fullscreen(app, None)?")
  })
})
