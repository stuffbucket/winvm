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
const SIZES = {
  small: { width: 720, height: 480 },
  large: { width: 1280, height: 900 },
}
const FOLDERS = encodeURIComponent(
  JSON.stringify({
    winvm: { folders: [{ path: "~/Downloads", ops: ["read"] }] },
  }),
)

async function open(scheme, size, query) {
  const page = await browser.newPage({
    viewport: SIZES[size],
    colorScheme: scheme,
    deviceScaleFactor: 2,
  })
  page.on("pageerror", (e) => {
    console.error(e)
    failed = true
  })
  await page.addInitScript({ path: join(VIEWER, "tests/render/fake-tauri.js") })
  await page.goto(
    `http://127.0.0.1:${server.address().port}/index.html?${query}`,
  )
  return page
}

async function settingsFromMenu(page) {
  await page.waitForFunction(() => window.__menuEnabled !== undefined)
  await page.evaluate(() => window.__fakeMenu("settings"))
  await page.waitForSelector(".settings-dialog[open]")
}

const tab = (page, name) => page.getByRole("tab", { name, exact: true })
const selectedTab = (page) =>
  page.locator('[role="tab"][aria-selected="true"]').textContent()
const shot = async (page, name) => {
  const panels = await page.locator('[role="tabpanel"]:visible').count()
  check(panels === 1, `${name}: one tab shows at a time`)
  await page.screenshot({
    path: join(OUT, `${name}.png`),
    animations: "disabled",
  })
}

try {
  for (const scheme of ["light", "dark"]) {
    for (const size of ["small", "large"]) {
      const at = `${scheme}-${size}`
      const page = await open(
        scheme,
        size,
        `state=running&machines=test-build:stopped&agents=${FOLDERS}`,
      )
      await page.waitForSelector(".machine-picker")
      await page.waitForFunction(
        () => window.__menuEnabled?.["vm-sleep"] === true,
      )
      await settingsFromMenu(page)
      await page
        .getByLabel("Idle minutes before saving", { exact: true })
        .waitFor()
      check(
        (await selectedTab(page)) === "VM",
        `${at}: Settings from a VM opens its VM tab`,
      )
      check(
        await page.evaluate(() => window.__menuEnabled?.["vm-stop"] === false),
        `${at}: native power is disabled while Settings is modal`,
      )
      const bounds = await page.locator(".settings-dialog").boundingBox()
      check(
        bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= SIZES[size].width + 1 &&
          bounds.y + bounds.height <= SIZES[size].height + 1,
        `${at}: Settings fits the window`,
      )
      await shot(page, `${at}-vm`)
      check(
        await page.evaluate(
          () => document.activeElement?.id === "settings-title",
        ),
        `${at}: Settings moves focus to its title, not a tab`,
      )
      await page.keyboard.press("Tab")
      check(
        await page.evaluate(
          () =>
            document.activeElement?.getAttribute("role") === "tab" &&
            document.activeElement.getAttribute("aria-selected") === "true",
        ),
        `${at}: Tab reaches the selected tab next`,
      )
      await shot(page, `${at}-vm-keyboard`)

      await page
        .getByRole("switch", { name: "Save when Windows is idle", exact: true })
        .click()
      await page.waitForFunction(() =>
        window.__policyWrites?.some((w) =>
          w.includes("autosave.enabled=false"),
        ),
      )
      await page.getByText("Saved", { exact: true }).first().waitFor()
      check(
        await page
          .getByLabel("Idle minutes before saving", { exact: true })
          .isDisabled(),
        `${at}: turning saves off disables their timing`,
      )
      await shot(page, `${at}-vm-saved`)
      await page
        .getByRole("switch", { name: "Save when Windows is idle", exact: true })
        .click()
      await page.waitForFunction(() =>
        window.__policyWrites?.some((w) => w.includes("autosave.enabled=true")),
      )
      const minutes = page.getByLabel("Idle minutes before saving", {
        exact: true,
      })
      await minutes.fill("15")
      await minutes.press("Enter")
      await page.waitForFunction(() =>
        window.__policyWrites?.some((w) =>
          w.includes("autosave.idleMinutes=15"),
        ),
      )
      check(
        (await page.evaluate(() => window.__policyWrites)).every(
          (w) => w.length === 1,
        ),
        `${at}: each VM change is written alone, as it is made`,
      )
      await page
        .getByText("Hardware", { exact: true })
        .first()
        .scrollIntoViewIfNeeded()
      await page.getByLabel("Processors", { exact: true }).waitFor()
      await shot(page, `${at}-vm-hardware`)
      await page
        .getByText("Devices and Windows sign-in", { exact: true })
        .scrollIntoViewIfNeeded()
      await shot(page, `${at}-vm-network`)

      await tab(page, "General").click()
      await page
        .getByRole("switch", {
          name: "Show an overlay while Windows is paused",
          exact: true,
        })
        .waitFor()
      await shot(page, `${at}-general`)

      await tab(page, "AI Agents").click()
      const levels = page.getByRole("group", { name: "MCP tools", exact: true })
      await levels.waitFor()
      check(
        (await levels
          .getByRole("button", { name: "Off", exact: true })
          .getAttribute("aria-pressed")) === "true",
        `${at}: agents start off`,
      )
      await shot(page, `${at}-agents`)
      const applied = (n) =>
        page.waitForFunction((k) => window.__agentApplies?.length === k, n)
      await levels.getByRole("button", { name: "Observe", exact: true }).click()
      await applied(1)
      await page.getByText("Saved", { exact: true }).first().waitFor()
      await levels.getByRole("button", { name: "Off", exact: true }).click()
      await applied(2)
      const changes = await page.evaluate(() =>
        window.__agentApplies.map((a) => a.change),
      )
      check(
        typeof changes[0] === "string" &&
          changes[0].includes("Observe") &&
          changes[1] === null,
        `${at}: widening names the change for Touch ID, narrowing doesn't ask`,
      )
      await page
        .getByText("Other Mac folders", { exact: true })
        .scrollIntoViewIfNeeded()
      await shot(page, `${at}-agents-folders`)

      await page.getByRole("button", { name: "Done", exact: true }).click()
      await page.waitForSelector(".settings-dialog", { state: "detached" })
      await page.close()

      for (const touchid of ["hold", "cancel"]) {
        const p = await open(scheme, size, `state=running&touchid=${touchid}`)
        await settingsFromMenu(p)
        await tab(p, "AI Agents").click()
        const g = p.getByRole("group", { name: "MCP tools", exact: true })
        await g.getByRole("button", { name: "Interact", exact: true }).click()
        if (touchid === "hold") {
          await p.getByText("Waiting for Touch ID…", { exact: true }).waitFor()
          check(
            (await g
              .getByRole("button", { name: "Interact", exact: true })
              .getAttribute("aria-pressed")) === "true",
            `${at}: the change shows while Touch ID is pending`,
          )
        } else {
          await p
            .getByText("Not changed — Touch ID was cancelled", { exact: true })
            .waitFor()
          check(
            (await g
              .getByRole("button", { name: "Off", exact: true })
              .getAttribute("aria-pressed")) === "true",
            `${at}: a cancelled Touch ID goes back to Off`,
          )
        }
        await shot(p, `${at}-agents-touchid-${touchid}`)
        await p.close()
      }

      for (const notify of ["not-asked", "denied", "unavailable"]) {
        const p = await open(
          scheme,
          size,
          `state=running&notify=${notify}&notifyTarget=settings/notifications`,
        )
        await p.waitForSelector(".settings-dialog[open]")
        check(
          (await selectedTab(p)) === "Notifications",
          `${at}: a notification click opens the Notifications tab`,
        )
        const permission = p.locator(".settings-group").first()
        await permission
          .getByRole("status")
          .filter({ hasNotText: "Checking" })
          .first()
          .waitFor()
        check(
          (await permission.getByRole("button").count()) ===
            (notify === "unavailable" ? 0 : 1),
          `${at}: ${notify} offers its one fix`,
        )
        await shot(p, `${at}-notifications-${notify}`)
        if (notify === "not-asked") {
          await permission
            .getByRole("button", { name: "Allow Notifications…", exact: true })
            .click()
          await p.getByRole("switch", { name: "Updates", exact: true }).click()
          await p.waitForFunction(() =>
            window.__settingWrites?.includes("notifications.updates=false"),
          )
          check(
            (await p.evaluate(() => window.__notifyAllows)) === 1,
            `${at}: Allow asks macOS once`,
          )
          await shot(p, `${at}-notifications-allowed`)
        }
        await p.close()
      }

      const none = await open(scheme, size, "firstRun=1")
      await settingsFromMenu(none)
      await tab(none, "VM").click()
      await none.getByText("No VMs yet", { exact: true }).waitFor()
      check(
        (await none.getByRole("tab").count()) === 4,
        `${at}: Settings has its four tabs with no VMs`,
      )
      await shot(none, `${at}-vm-none`)
      await none.close()
    }
  }
} finally {
  await browser.close()
  server.close()
}
console.log(`screenshots in ${OUT}`)
process.exit(failed ? 1 : 0)
