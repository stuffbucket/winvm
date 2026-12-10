import { afterAll, afterEach, describe, expect, it, jest } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { WindowsSetupState } from "../ui/src/features/media/state"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const { WindowsMediaSetup } = await import(
  "../ui/src/features/media/WindowsMediaSetup"
)

type Root = ReturnType<typeof createRoot>
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})
afterAll(() => GlobalRegistrator.unregister())

function render(state: WindowsSetupState): {
  readonly download: ReturnType<typeof jest.fn>
  readonly choose: ReturnType<typeof jest.fn>
  readonly build: ReturnType<typeof jest.fn>
  readonly start: ReturnType<typeof jest.fn>
  readonly displayRetry: ReturnType<typeof jest.fn>
  readonly openMicrosoft: ReturnType<typeof jest.fn>
} {
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  const download = jest.fn()
  const choose = jest.fn()
  const build = jest.fn()
  const start = jest.fn()
  const displayRetry = jest.fn()
  const openMicrosoft = jest.fn()
  act(() => {
    root?.render(
      <WindowsMediaSetup
        state={state}
        onDownload={download}
        onChoose={choose}
        onBuild={build}
        onStart={start}
        onDisplayRetry={displayRetry}
        onOpenMicrosoft={openMicrosoft}
      />,
    )
  })
  return { download, choose, build, start, displayRetry, openMicrosoft }
}

const button = (name: RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((item) =>
    name.test(item.textContent),
  )
  if (!(found instanceof HTMLButtonElement))
    throw new Error(`no button /${name.source}/`)
  return found
}

describe("Windows first-run media", () => {
  it("starts with two human choices and keeps implementation terms out of the lead", () => {
    const calls = render({ kind: "welcome", notice: null })
    expect(document.querySelectorAll(".media-choice")).toHaveLength(2)
    expect(document.querySelector(".media-setup__lead")?.textContent).toBe(
      "We need a copy of the Windows installer disk that works with ARM64 Apple silicon.",
    )
    expect(document.body.textContent).toContain("Use a copy you already have")
    expect(document.body.textContent).not.toMatch(/validate|storage/i)

    act(() => {
      button(/Get Windows 11/).click()
      button(/Choose a file/).click()
    })
    expect(calls.download).toHaveBeenCalledTimes(1)
    expect(calls.choose).toHaveBeenCalledTimes(1)
  })

  it("shows real download progress without exposing the Microsoft page", () => {
    render({
      kind: "acquiring",
      step: "downloading",
      received: 25,
      total: 100,
    })
    expect(document.body.textContent).toContain("25%")
    const progress = document.querySelector("progress")
    expect(progress?.value).toBe(25)
    expect(progress?.max).toBe(100)
    expect(document.querySelectorAll("button")).toHaveLength(0)
  })

  it("confirms an external selection and puts the next action directly after it", () => {
    const calls = render({
      kind: "ready",
      selection: { path: "/external/Windows 11.iso", source: "external" },
    })
    expect(document.querySelector(".media-selection__name")?.textContent).toBe(
      "Windows 11.iso",
    )
    expect(document.body.textContent).toContain(
      "won't copy, move, or delete it",
    )
    expect(document.querySelector(".media-ready__actions")).not.toBeNull()
    act(() => {
      button(/Install and start Windows/).click()
    })
    expect(calls.build).toHaveBeenCalledTimes(1)
  })

  it("shows changing build work and removes every competing action", () => {
    render({
      kind: "building",
      selection: { path: "/managed/windows.iso", source: "managed" },
      stage: "installing",
    })
    expect(document.body.textContent).toContain("Installing Windows")
    expect(
      document.querySelector('[aria-current="step"]')?.textContent,
    ).toContain("Install Windows")
    expect(document.querySelector(".media-activity")).not.toBeNull()
    expect(document.querySelectorAll("button")).toHaveLength(0)
    expect(document.body.textContent).not.toContain("Choose a file")
    expect(document.body.textContent).not.toContain("%")
  })

  it("puts Microsoft's download page in the download error", () => {
    const calls = render({
      kind: "failed",
      at: "download",
      reason: "microsoft",
    })
    const link = document.querySelector<HTMLAnchorElement>(".callout a")
    expect(link?.href).toBe(
      "https://www.microsoft.com/en-us/software-download/windows11arm64",
    )
    act(() => {
      link?.click()
    })
    expect(calls.openMicrosoft).toHaveBeenCalledTimes(1)
  })

  it("names a Microsoft link timeout instead of a stopped download", () => {
    render({ kind: "failed", at: "download", reason: "linkTimeout" })
    expect(document.body.textContent).toContain(
      "Microsoft took too long to prepare the download",
    )
    expect(document.body.textContent).toContain(
      "Microsoft did not prepare a download link in time",
    )
    expect(document.body.textContent).not.toContain(
      "Windows stopped downloading unexpectedly",
    )
  })

  it("keeps the selection and gives a human retry after a build failure", () => {
    const calls = render({
      kind: "failed",
      at: "build",
      selection: { path: "/managed/windows.iso", source: "managed" },
    })
    expect(document.body.textContent).toContain("Windows wasn't installed")
    expect(document.body.textContent).not.toContain("keeper.sock")
    expect(document.body.textContent).not.toContain("qcow2")
    act(() => {
      button(/Try installing again/).click()
      button(/Choose a different file/).click()
    })
    expect(calls.build).toHaveBeenCalledTimes(1)
    expect(calls.choose).toHaveBeenCalledTimes(1)
  })

  it("turns a failed first start into a real retry", () => {
    const calls = render({ kind: "failed", at: "start" })
    expect(document.body.textContent).toContain("installation is safe")
    act(() => {
      button(/Try starting Windows/).click()
    })
    expect(calls.start).toHaveBeenCalledTimes(1)
  })

  it("keeps setup visible while the desktop opens", () => {
    render({ kind: "starting", step: "display" })
    expect(document.body.textContent).toContain(
      "Waiting for the Windows desktop",
    )
    expect(document.querySelector(".media-activity")).not.toBeNull()
  })

  it("can retry when the running machine's display does not appear", () => {
    const calls = render({ kind: "failed", at: "display" })
    expect(document.body.textContent).toContain(
      "Windows started, but its screen did not appear",
    )
    act(() => {
      button(/Try showing Windows/).click()
    })
    expect(calls.displayRetry).toHaveBeenCalledTimes(1)
  })

  it("returns a cancelled download to usable choices", () => {
    render({ kind: "welcome", notice: "cancelled" })
    expect(document.body.textContent).toContain("Nothing was saved")
    expect(button(/Get Windows 11/).disabled).toBeFalse()
    expect(button(/Choose a file/).disabled).toBeFalse()
  })
})
