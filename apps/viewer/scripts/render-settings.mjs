import { createReadStream, existsSync, mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { extname, join, resolve } from "node:path"

const VIEWER = resolve(import.meta.dirname, "..")
const DIST = join(VIEWER, "dist")
const OUT = resolve(process.argv[2] ?? "/tmp/winvm-settings-render")
if (!process.env.PLAYWRIGHT_DIR) throw new Error("set PLAYWRIGHT_DIR=/tmp/pw")
const { webkit } = createRequire(
  join(resolve(process.env.PLAYWRIGHT_DIR), "package.json"),
)("playwright")
mkdirSync(OUT, { recursive: true })
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
}
const server = createServer((req, res) => {
  const path = join(
    DIST,
    decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname),
  )
  if (!path.startsWith(`${DIST}/`) || !existsSync(path))
    return void res.writeHead(404).end()
  res.writeHead(200, {
    "content-type": types[extname(path)] ?? "application/octet-stream",
  })
  createReadStream(path).pipe(res)
})
await new Promise((r) => server.listen(0, "127.0.0.1", r))
const browser = await webkit.launch()
let failed = false
const check = (ok, message) => {
  console.log(`${ok ? "ok" : "FAIL"} ${message}`)
  if (!ok) failed = true
}
try {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 800 },
      colorScheme: scheme,
      deviceScaleFactor: 2,
    })
    page.on("pageerror", (e) => {
      console.error(e)
      failed = true
    })
    await page.addInitScript({
      path: join(VIEWER, "tests/render/fake-tauri.js"),
    })
    await page.goto(
      `http://127.0.0.1:${server.address().port}/index.html?state=running&machines=test-build:stopped&agents=${encodeURIComponent(JSON.stringify({ winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] } }))}`,
    )
    await page.waitForSelector(".machine-picker")
    await page.waitForFunction(
      () => window.__menuEnabled?.["vm-sleep"] === true,
    )
    await page.evaluate(() => window.__fakeMenu("settings"))
    await page.waitForSelector(".settings-dialog[open]")
    await page
      .getByLabel("Idle minutes before saving", { exact: true })
      .waitFor()
    check(
      await page.evaluate(() => window.__menuEnabled?.["vm-stop"] === false),
      `${scheme}: native power is disabled while Settings is modal`,
    )
    await page
      .getByLabel("Idle minutes before saving", { exact: true })
      .fill("15")
    await page.getByLabel("Automatic saves to keep", { exact: true }).fill("5")
    await page.getByRole("button", { name: "Apply Policy" }).click()
    await page.waitForFunction(() => window.__policyWrites?.length === 1)
    const writes = await page.evaluate(() => window.__policyWrites)
    check(
      JSON.stringify(writes) ===
        JSON.stringify([["autosave.idleMinutes=15", "autosave.keep=5"]]),
      `${scheme}: applies only two changed settings`,
    )
    await page.screenshot({ path: join(OUT, `${scheme}-policy.png`) })
    await page.getByText("Processors, memory and disk", { exact: true }).click()
    await page.getByLabel("Processors", { exact: true }).waitFor()
    await page.screenshot({ path: join(OUT, `${scheme}-hardware.png`) })
    const bounds = await page.locator(".settings-dialog").boundingBox()
    check(
      bounds.x >= 0 && bounds.y >= 0 && bounds.y + bounds.height <= 801,
      `${scheme}: Settings fits the window`,
    )
    await page.setViewportSize({ width: 1000, height: 1600 })
    const agents = page.locator(".agents")
    await agents.getByText("Every VM", { exact: true }).waitFor()
    check(
      await agents
        .locator("select")
        .evaluateAll((all) =>
          all.every((s) => s.value === "off" || s.value === "inherit"),
        ),
      `${scheme}: every VM starts off`,
    )
    await agents.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(OUT, `${scheme}-agents-off.png`) })
    const applied = (n) =>
      page.waitForFunction((k) => window.__agentApplies?.length === k, n)
    await page
      .getByLabel("MCP tools access for canvas-test", { exact: true })
      .selectOption("interact")
    await applied(1)
    await page.getByLabel("MCP tools", { exact: true }).selectOption("observe")
    await applied(2)
    await agents.getByLabel("Write", { exact: true }).check()
    await applied(3)
    await page
      .getByLabel("cua access for test-build", { exact: true })
      .selectOption("off")
    await applied(4)
    const changes = await page.evaluate(() =>
      window.__agentApplies.map((a) => a.change),
    )
    check(
      changes.slice(0, 3).every((c) => c?.startsWith("change winvm")) &&
        changes[3] === null,
      `${scheme}: widening asks to confirm, narrowing doesn't`,
    )
    await agents.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(OUT, `${scheme}-agents.png`) })
    await page.setViewportSize({ width: 1000, height: 800 })
    await page.getByRole("button", { name: "Done", exact: true }).click()
    await page.waitForSelector(".settings-dialog", { state: "detached" })
    await page.waitForFunction(
      () => window.__menuEnabled?.["vm-sleep"] === true,
    )
    await page.evaluate(() => window.__fakeMenu("view-details"))
    await page.waitForSelector(".panel")
    check(
      (await page.locator(".panel").count()) === 1,
      `${scheme}: native View action opens Details`,
    )
    await page.close()
    for (const notify of ["not-asked", "denied", "unavailable"]) {
      const shot = await browser.newPage({
        viewport: { width: 1000, height: 1600 },
        colorScheme: scheme,
        deviceScaleFactor: 2,
      })
      shot.on("pageerror", (e) => {
        console.error(e)
        failed = true
      })
      await shot.addInitScript({
        path: join(VIEWER, "tests/render/fake-tauri.js"),
      })
      await shot.goto(
        `http://127.0.0.1:${server.address().port}/index.html?state=running&machines=test-build:stopped&notify=${notify}&notifyTarget=settings/notifications`,
      )
      const section = shot.locator(".notifications")
      await section.waitFor()
      await shot.waitForSelector(".settings-dialog[open]")
      await section
        .getByRole("status")
        .filter({ hasNotText: "Checking" })
        .waitFor()
      check(
        (await section.getByRole("button").count()) ===
          (notify === "unavailable" ? 0 : 1),
        `${scheme}: ${notify} offers its one fix`,
      )
      await section.scrollIntoViewIfNeeded()
      await shot.screenshot({
        path: join(OUT, `${scheme}-notifications-${notify}.png`),
      })
      if (notify === "not-asked") {
        await section
          .getByRole("button", { name: "Allow Notifications…", exact: true })
          .click()
        await section
          .getByText("winvm can show notifications.", { exact: true })
          .waitFor()
        await section.getByLabel("Updates", { exact: true }).uncheck()
        await shot.waitForFunction(() =>
          window.__settingWrites?.includes("notifications.updates=false"),
        )
        check(
          (await shot.evaluate(() => window.__notifyAllows)) === 1,
          `${scheme}: Allow asks macOS once`,
        )
        await shot.screenshot({
          path: join(OUT, `${scheme}-notifications-allowed.png`),
        })
      }
      await shot.close()
    }
  }
} finally {
  await browser.close()
  server.close()
}
console.log(`screenshots in ${OUT}`)
process.exit(failed ? 1 : 0)
