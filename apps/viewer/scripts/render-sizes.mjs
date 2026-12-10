import { createReadStream, existsSync, mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { extname, join, resolve } from "node:path"

const VIEWER = resolve(import.meta.dirname, "..")
const DIST = resolve(VIEWER, "dist")
const FAKE = resolve(VIEWER, "tests", "render", "fake-tauri.js")

const args = process.argv.slice(2)
const flagValue = (name) => {
  const i = args.indexOf(name)
  return i === -1 ? undefined : args[i + 1]
}
const quick = args.includes("--quick")
const OUT = resolve(
  args.find(
    (a, i) =>
      !a.startsWith("--") &&
      !["--sizes", "--dsf", "--screens"].includes(args[i - 1] ?? ""),
  ) ?? "/tmp/winvm-sizes-render",
)

const ALL_SIZES = ["640x420", "820x520", "1000x800", "1440x900", "1920x1080"]
const MAIN_MIN_WIDTH = 720
const QUICK_SIZES = ["820x520", "1440x900", "1920x1080"]
const sizes = (
  flagValue("--sizes")?.split(",") ?? (quick ? QUICK_SIZES : ALL_SIZES)
).map((s) => {
  const [width, height] = s.split("x").map(Number)
  return { width, height }
})
const factors = (
  flagValue("--dsf")?.split(",") ?? (quick ? ["1", "2"] : ["1", "1.5", "2"])
).map(Number)
const SCREENS = [
  "overview-stowed",
  "overview-stopped",
  "first-run",
  "first-run-downloading",
  "first-run-selected",
  "first-run-building",
  "checkpoints",
  "menu",
]
const screens = flagValue("--screens")?.split(",") ?? SCREENS

const dir = process.env.PLAYWRIGHT_DIR
if (dir === undefined) {
  console.error(
    "set PLAYWRIGHT_DIR to a folder with playwright installed (see the comment at the top)",
  )
  process.exit(2)
}
const { webkit } = createRequire(join(resolve(dir), "package.json"))(
  "playwright",
)
if (!existsSync(join(DIST, "index.html"))) {
  console.error("no dist/index.html: run `bun scripts/build-ui.ts` first")
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
}
const server = createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)
  const path = join(DIST, url)
  if (!path.startsWith(DIST) || !existsSync(path)) {
    res.writeHead(404).end()
    return
  }
  res.writeHead(200, {
    "content-type": TYPES[extname(path)] ?? "application/octet-stream",
  })
  createReadStream(path).pipe(res)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const port = server.address().port

const browser = await webkit.launch()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (ok, what) => {
  if (!ok) {
    console.log(`FAIL ${what}`)
    failed += 1
  }
}

async function open(scheme, size, factor, query) {
  const page = await browser.newPage({
    viewport: size,
    deviceScaleFactor: factor,
    colorScheme: scheme,
  })
  page.on("pageerror", (e) =>
    console.error(`[${scheme}] page error: ${e.message}`),
  )
  await page.addInitScript({ path: FAKE })
  await page.goto(`http://127.0.0.1:${String(port)}/index.html?${query}`)
  return page
}

const rect = (page, selector) =>
  page.evaluate((s) => {
    const el = document.querySelector(s)
    if (el === null) return null
    const r = el.getBoundingClientRect()
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      right: r.right,
      bottom: r.bottom,
    }
  }, selector)

async function checkOverview(page, label, size, { notes, media = false }) {
  const toolbar = await rect(page, ".toolbar")
  const title = await rect(page, ".overview__title")
  const column = await rect(page, ".overview__content")
  const shown = (r) => (r !== null && r.width > 0 ? r : null)
  const list = shown(await rect(page, ".abilities__list"))
  const start = media ? null : await rect(page, ".overview .btn--primary")
  const note = notes ? await rect(page, ".notes") : null
  const facts = await rect(page, ".facts")
  const sideways = await page.evaluate(
    () =>
      document.documentElement.scrollWidth > window.innerWidth + 0.5 ||
      document.querySelector(".overview")?.scrollWidth >
        document.querySelector(".overview").clientWidth + 0.5,
  )
  check(!sideways, `${label}: the page scrolls sideways`)
  const setupToolbar = await page.locator(".toolbar--setup").count()
  check(
    setupToolbar === (media ? 1 : 0),
    `${label}: ${media ? "setup" : "machine"} toolbar mode is not active`,
  )
  if (size.width >= MAIN_MIN_WIDTH) {
    const bar = await page.evaluate(() => ({
      over:
        document.querySelector(".toolbar").scrollWidth >
        document.querySelector(".toolbar").clientWidth + 0.5,
      picker:
        document.querySelector(".machine-picker")?.getBoundingClientRect()
          .width ?? 0,
    }))
    check(!bar.over, `${label}: the toolbar overflows`)
    if (!media)
      check(
        bar.picker >= 100,
        `${label}: the machine's name has no room in the toolbar (${bar.picker.toFixed(0)} px)`,
      )
  }
  if (title === null || column === null || toolbar === null)
    return check(false, `${label}: no heading, column or toolbar`)
  check(
    title.y - toolbar.bottom >= 24,
    `${label}: ${String((title.y - toolbar.bottom).toFixed(1))} px between the toolbar and the heading (want 24 or more)`,
  )
  check(
    title.right <= column.right + 0.5 && title.x >= column.x - 0.5,
    `${label}: the heading is outside the column`,
  )
  const edges = [title.x, note?.x, facts?.x, start?.x, list?.x].filter(
    (v) => v !== undefined && v !== null,
  )
  check(
    Math.max(...edges) - Math.min(...edges) < 1.5,
    `${label}: the blocks do not share a left edge (${edges.map((v) => v.toFixed(1)).join(", ")})`,
  )
  if (note !== null && list !== null)
    check(
      Math.abs(note.width - list.width) < 1.5,
      `${label}: the note is ${note.width.toFixed(0)} px wide and the list ${list.width.toFixed(0)}`,
    )
  const oneLine = await page.evaluate(() => {
    const h = document.querySelector(".overview__title")
    const lines = Math.round(
      h.getBoundingClientRect().height /
        parseFloat(getComputedStyle(h).lineHeight),
    )
    const probe = h.cloneNode(true)
    probe.style.cssText =
      "position:absolute;visibility:hidden;white-space:nowrap;width:max-content"
    h.parentElement.appendChild(probe)
    const natural = probe.getBoundingClientRect().width
    probe.remove()
    return { lines, natural }
  })
  if (oneLine.lines > 1)
    check(
      oneLine.natural > title.width + 0.5,
      `${label}: the heading wraps (${String(oneLine.lines)} lines) though it fits on one line at ${oneLine.natural.toFixed(0)} px in a ${title.width.toFixed(0)} px column`,
    )
  const content = await rect(page, ".overview")
  if (content !== null && size.width >= 820) {
    const empty = content.right - column.right
    const gutter = column.x - content.x
    check(
      Math.abs(empty - gutter) < 2 || column.width >= 640,
      `${label}: the column hugs the left (${gutter.toFixed(0)} px left, ${empty.toFixed(0)} px right, ${column.width.toFixed(0)} px wide)`,
    )
  }
}

async function checkMedia(page, label, screen) {
  const chrome = await page.evaluate(() => ({
    setup: document
      .querySelector(".toolbar")
      ?.classList.contains("toolbar--setup"),
    picker: document.querySelector(".machine-picker") !== null,
    buttons: document.querySelectorAll(".toolbar button").length,
    menu: window.__menuEnabled,
  }))
  check(chrome.setup === true, `${label}: setup does not own the toolbar`)
  check(!chrome.picker, `${label}: setup shows the machine picker`)
  check(chrome.buttons === 0, `${label}: setup shows machine toolbar actions`)
  check(chrome.menu?.settings === true, `${label}: setup disables Settings`)
  for (const [id, enabled] of Object.entries(chrome.menu ?? {}))
    if (id !== "settings")
      check(!enabled, `${label}: setup leaves native ${id} enabled`)

  if (screen === "first-run") {
    const spacing = await page.evaluate(() =>
      [...document.querySelectorAll(".media-choice")].map((choice) => {
        const copy = choice.querySelector("p")?.getBoundingClientRect()
        const action = choice.querySelector("button")?.getBoundingClientRect()
        return copy === undefined || action === undefined
          ? null
          : action.top - copy.bottom
      }),
    )
    check(
      spacing.every((gap) => gap !== null && gap >= 12),
      `${label}: a choice button crowds its explanation (${spacing.join(", ")})`,
    )
  }
  if (screen === "first-run-downloading") {
    const progress = await rect(page, ".media-download-progress")
    const buttons = await page.locator(".media-setup button").count()
    check(progress !== null, `${label}: no visible download progress`)
    check(buttons === 0, `${label}: download leaves competing actions`)
  }
  if (screen === "first-run-selected") {
    const selection = await rect(page, ".media-selection")
    const actions = await rect(page, ".media-ready__actions")
    check(
      selection !== null &&
        actions !== null &&
        Math.abs(selection.x - actions.x) < 1.5,
      `${label}: the selected file and next action do not share a left edge`,
    )
  }
  if (screen === "first-run-building") {
    const current = await rect(page, '.media-steps [aria-current="step"]')
    const activity = await rect(page, ".media-activity")
    const buttons = await page.locator(".media-setup button").count()
    check(current !== null, `${label}: no current installation step`)
    check(activity !== null, `${label}: no visible installation activity`)
    check(
      buttons === 0,
      `${label}: ${String(buttons)} competing actions remain`,
    )
  }
}

const shots = []
for (const scheme of ["dark", "light"]) {
  for (const factor of factors) {
    for (const size of sizes) {
      const tag = `${String(size.width)}x${String(size.height)}@${String(factor)}x`
      for (const screen of screens) {
        const label = `${scheme} ${screen} ${tag}`
        let page
        if (screen === "overview-stowed") {
          page = await open(scheme, size, factor, "state=stowed")
          await page.waitForSelector(".notes__field")
          await wait(700)
          await checkOverview(page, label, size, { notes: true })
        } else if (screen === "overview-stopped") {
          page = await open(scheme, size, factor, "state=stopped")
          await page.waitForSelector(".overview__title")
          await wait(500)
          await checkOverview(page, label, size, { notes: false })
        } else if (screen.startsWith("first-run")) {
          const query =
            screen === "first-run"
              ? "firstRun=1"
              : screen === "first-run-downloading"
                ? "firstRun=1&downloadHold=1"
                : "firstRun=1&media=ready&buildStage=installing"
          page = await open(scheme, size, factor, query)
          await page.waitForSelector(".media-setup")
          if (screen === "first-run-downloading") {
            await page.getByText("Get Windows 11").click()
            await page.waitForSelector(".media-download-progress")
          } else if (screen === "first-run-building") {
            await page.getByText("Install and start Windows").click()
            await page.waitForSelector(".media-steps")
          }
          await wait(500)
          await checkOverview(page, label, size, { notes: false, media: true })
          await checkMedia(page, label, screen)
        } else if (screen === "checkpoints") {
          page = await open(scheme, size, factor, "")
          await page.waitForSelector(".display")
          await page.evaluate(() => window.__fakeScreen())
          await wait(200)
          await page.evaluate(() => window.__fakeMenu("checkpoints"))
          await page.waitForSelector(".checkpoints")
          await wait(1500)
        } else {
          page = await open(
            scheme,
            size,
            factor,
            "state=stowed&machines=pi:stopped,scratch:running,old:paused,archive:missing",
          )
          await page.waitForSelector(".machine-picker")
          await wait(500)
          await page.click(".machine-picker")
          await page.waitForSelector('[role="menu"]')
          await wait(300)
          const menu = await rect(page, ".menu")
          check(
            menu !== null &&
              menu.right <= size.width &&
              menu.bottom <= size.height &&
              menu.x >= 0,
            `${label}: the menu leaves the window`,
          )
        }
        const file = join(OUT, `${scheme}-${screen}-${tag}.png`)
        await page.screenshot({ path: file })
        shots.push(file)
        await page.close()
      }
    }
  }
}

await browser.close()
server.close()
console.log(
  `${String(shots.length)} screenshots in ${OUT}; ${failed === 0 ? "all checks pass" : `${String(failed)} checks FAILED`}`,
)
process.exit(failed === 0 ? 0 : 1)
