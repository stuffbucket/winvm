import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  type Mock,
  mock,
  setSystemTime,
} from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { JSX } from "react"

GlobalRegistrator.register()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const { act } = await import("react")
const { createRoot } = await import("react-dom/client")
const cp = await import("../ui/src/features/checkpoints/checkpoints")
const { loadSettings, parseSettings, saveSettings } = await import(
  "../ui/src/features/checkpoints/settings"
)
const {
  CHECKPOINT_TITLE_MAX,
  CheckpointDetails,
  CheckpointDetailsLayer,
  PANEL_EXIT_MS,
  draftOf,
  shortReason,
  tagsOf,
} = await import("../ui/src/features/checkpoints/CheckpointDetails")
const { t } = await import("../ui/src/i18n")
const { ConfirmDialog } = await import("../ui/src/components/ConfirmDialog")
const { ControlBar } = await import("../ui/src/features/checkpoints/ControlBar")
const { ZoomControl, ZOOM_SHOWN_MS, pointerNear } = await import(
  "../ui/src/features/checkpoints/ZoomControl"
)
const {
  levelFor,
  textScale,
  FULL_WIDTH,
  NAME_WIDTH,
  MIN_TEXT,
  CheckpointCard,
  cardLabel,
  absoluteTime,
  kindIcon,
  kindLabel,
  kindTip,
} = await import("../ui/src/features/checkpoints/CheckpointCard")
const { NewCheckpointForm } = await import(
  "../ui/src/features/checkpoints/NewCheckpoint"
)
const { CheckpointLook } = await import(
  "../ui/src/features/checkpoints/CheckpointLook"
)
const { usePicture } = await import("../ui/src/features/checkpoints/pictures")
const { parseNote, parseSaves } = await import("../ui/src/model")
const { centreOf, clampCamera, fitRect } = await import("@winvm/canvas")

type Checkpoint =
  import("../ui/src/features/checkpoints/checkpoints").Checkpoint
type CardBox = import("../ui/src/features/checkpoints/checkpoints").CardBox
type Moves = import("../ui/src/features/checkpoints/checkpoints").Moves

afterAll(() => GlobalRegistrator.unregister())

const at = (y: number, m: number, d: number, h = 12, min = 0): string =>
  new Date(y, m - 1, d, h, min).toISOString()

function checkpoint(
  name: string,
  createdAt: string,
  extra: Partial<Checkpoint> = {},
): Checkpoint {
  return {
    name,
    kind: "manual",
    createdAt,
    bytes: 1,
    compatible: true,
    title: null,
    screenshot: null,
    thumbnail: null,
    notes: null,
    incompatible: [],
    ...extra,
  }
}

const list = [
  checkpoint("a", at(2026, 8, 9, 10)),
  checkpoint("b", at(2026, 10, 20, 9)),
  checkpoint("c", at(2026, 10, 20, 15)),
  checkpoint("d", at(2026, 10, 21, 8)),
]

describe("the timeline layout", () => {
  const layout = cp.layoutTimeline(list, 16 / 10)

  it("keeps every checkpoint in time order, oldest first", () => {
    expect(layout.order).toEqual(["a", "b", "c", "d"])
    expect([...layout.cards.keys()].sort()).toEqual(["a", "b", "c", "d"])
  })

  it("makes one block per day, oldest at the top, Now at the bottom", () => {
    expect(layout.days.map((d) => d.key)).toEqual([
      "2026-08-09",
      "2026-10-20",
      "2026-10-21",
    ])
    const tops = layout.days.map((d) => d.y)
    expect(tops[0]).toBeLessThan(tops[1] ?? 0)
    expect(tops[1]).toBeLessThan(tops[2] ?? 0)
    const newest = layout.days.at(-1)
    expect(newest).toBeDefined()
    expect((newest?.y ?? 0) + (newest?.height ?? 0)).toBeLessThan(layout.now.y)
    expect(layout.now.y).toBe(0)
  })

  it("lays a day out left to right in the order taken, and draws older days smaller", () => {
    const b = layout.cards.get("b")
    const c = layout.cards.get("c")
    const d = layout.cards.get("d")
    const a = layout.cards.get("a")
    expect(b?.y).toBe(c?.y)
    expect(b?.x ?? 0).toBeLessThan(c?.x ?? 0)
    expect(d?.scale).toBe(1)
    expect(b?.scale).toBeCloseTo(cp.DEPTH_STEP, 6)
    expect(a?.scale).toBeCloseTo(cp.DEPTH_STEP ** 2, 6)
    expect(cp.depthScale(50)).toBe(cp.DEPTH_MIN)
  })

  it("centres each day over Now, and wraps a busy day after `columns`", () => {
    const busy = Array.from({ length: 8 }, (_, i) =>
      checkpoint(`x${String(i)}`, at(2026, 10, 21, 8, i)),
    )
    const l = cp.layoutTimeline(busy, 16 / 10, 3)
    const day = l.days[0]
    expect(day).toBeDefined()
    expect((day?.x ?? 0) + (day?.width ?? 0) / 2).toBeCloseTo(0, 6)
    const lines = new Set(busy.map((c) => l.cards.get(c.name)?.y))
    expect(lines.size).toBe(3)
    const last = ["x6", "x7"].map((n) => l.cards.get(n))
    const mid =
      ((last[0]?.x ?? 0) + (last[1]?.x ?? 0) + (last[1]?.width ?? 0)) / 2
    expect(mid).toBeCloseTo(0, 6)
  })

  it("gives Now the screen's own shape, so it can stand exactly where the screen is", () => {
    const wide = cp.layoutTimeline([], 2)
    expect(wide.now.width / wide.now.frame).toBeCloseTo(2, 2)
    const fallback = cp.layoutTimeline([], Number.NaN)
    expect(fallback.now.width / fallback.now.frame).toBeCloseTo(1.6, 2)
    expect(cp.frameOf(wide.now)).toEqual({
      x: wide.now.x,
      y: wide.now.y,
      width: wide.now.width,
      height: wide.now.frame,
    })
  })

  it("bounds everything, dates included", () => {
    const b = layout.bounds
    for (const r of [
      layout.now,
      ...layout.cards.values(),
      ...layout.days.map(cp.withLabel),
    ]) {
      expect(r.x).toBeGreaterThanOrEqual(b.x - 1e-6)
      expect(r.y).toBeGreaterThanOrEqual(b.y - 1e-6)
      expect(r.x + r.width).toBeLessThanOrEqual(b.x + b.width + 1e-6)
      expect(r.y + r.height).toBeLessThanOrEqual(b.y + b.height + 1e-6)
    }
  })

  it("opens on Now and the newest two days", () => {
    const v = cp.openingView(layout)
    const second = layout.days[1]
    expect(second).toBeDefined()
    if (second !== undefined) expect(v.y).toBeCloseTo(cp.withLabel(second).y, 6)
    expect(v.y + v.height).toBeCloseTo(layout.now.y + layout.now.height, 6)
  })

  it("keeps the camera in reach of the stack whatever the zoom", () => {
    const view = { width: 1280, height: 820 }
    const fit = fitRect(layout.bounds, view, 48)
    const lost = clampCamera(
      { x: 99_999, y: -99_999, zoom: 50 },
      layout.bounds,
      view,
      96,
      { min: fit.zoom * 0.85, max: 3 },
    )
    expect(lost.zoom).toBe(3)
    const c = centreOf(lost, view)
    expect(c.x).toBeGreaterThanOrEqual(layout.bounds.x)
    expect(c.x).toBeLessThanOrEqual(layout.bounds.x + layout.bounds.width)
    expect(c.y).toBeGreaterThanOrEqual(layout.bounds.y)
    expect(c.y).toBeLessThanOrEqual(layout.bounds.y + layout.bounds.height)
  })
})

describe("the timeline's ticks", () => {
  const words = {
    now: "Now",
    today: "Today",
    yesterday: "Yesterday",
    locale: "en-US",
  }
  const now = new Date(2026, 9, 21, 16)
  const days = cp.layoutTimeline(list, 1.6).days

  it("spaces a tick per day evenly, Now last, months named where they start", () => {
    const ticks = cp.timelineTicks(days, now, words)
    expect(ticks.map((t) => t.at)).toEqual([0, 1 / 3, 2 / 3, 1])
    expect(ticks.map((t) => t.month)).toEqual(["August", "October", null, null])
    expect(ticks.map((t) => t.label)).toEqual([
      "August 9",
      "Yesterday",
      "Today",
      "Now",
    ])
    expect(ticks.at(-1)?.kind).toBe("now")
  })

  it("says the weekday within the week, and the year when it isn't this one", () => {
    expect(cp.dayLabel(new Date(2026, 9, 17), now, words)).toBe("Saturday")
    expect(cp.dayLabel(new Date(2025, 11, 30), now, words)).toBe("Dec 30, 2025")
    const ticks = cp.timelineTicks(
      [{ key: "2025-12-30", date: new Date(2025, 11, 30) }],
      now,
      words,
    )
    expect(ticks[0]?.month).toBe("December 2025")
  })

  it("finds the tick nearest a point on the timeline, and the day nearest the view", () => {
    const ticks = cp.timelineTicks(days, now, words)
    expect(cp.tickAt(ticks, 0.05)?.key).toBe("2026-08-09")
    expect(cp.tickAt(ticks, 0.95)?.key).toBe("now")
    const layout = cp.layoutTimeline(list, 1.6)
    expect(cp.dayNearest(layout, { x: 0, y: layout.now.y + 10 })).toBeNull()
    const top = layout.days[0]
    expect(cp.dayNearest(layout, { x: 0, y: (top?.y ?? 0) + 1 })).toBe(0)
  })

  it("steps one checkpoint older or newer, from Now to the newest", () => {
    const order = ["a", "b", "c"]
    expect(cp.stepThrough(order, null, -1)).toBe("c")
    expect(cp.stepThrough(order, null, 1)).toBeNull()
    expect(cp.stepThrough(order, "b", -1)).toBe("a")
    expect(cp.stepThrough(order, "a", -1)).toBe("a")
    expect(cp.stepThrough(order, "c", 1)).toBeNull()
    expect(cp.stepThrough([], null, -1)).toBeNull()
  })
})

describe("search", () => {
  const notes = (title: string | null, text: string, tags: string[] = []) => ({
    title,
    text,
    tags,
  })
  const all = [
    checkpoint("office-installed", at(2026, 10, 16), {
      title: "Office installed",
      notes: notes("Office installed", "Excel **activated**", ["office"]),
    }),
    checkpoint("before-update", at(2026, 10, 18), {
      notes: notes(null, "KB5050094 pending", ["updates"]),
    }),
    checkpoint("auto-1", at(2026, 10, 19), { kind: "auto" }),
  ]
  const when = (c: Checkpoint): string => c.createdAt
  it("matches names, titles, notes, tags and kinds, every word, newest first", () => {
    expect(
      cp.searchCheckpoints(all, "office", when).map((c) => c.name),
    ).toEqual(["office-installed"])
    expect(
      cp.searchCheckpoints(all, "KB5050094", when).map((c) => c.name),
    ).toEqual(["before-update"])
    expect(
      cp.searchCheckpoints(all, "updates pending", when).map((c) => c.name),
    ).toEqual(["before-update"])
    expect(cp.searchCheckpoints(all, "updates office", when)).toEqual([])
    expect(cp.searchCheckpoints(all, "AUTO", when).map((c) => c.name)).toEqual([
      "auto-1",
    ])
    expect(cp.searchCheckpoints(all, "   ", when)).toEqual([])
  })
  it("names a card by its title, and marks one with notes", () => {
    expect(cp.shownName(all[0] as Checkpoint)).toBe("Office installed")
    expect(cp.shownName(all[2] as Checkpoint)).toBe("auto-1")
    expect(cp.hasNotes(all[1] as Checkpoint)).toBe(true)
    expect(
      cp.hasNotes(
        checkpoint("t", at(2026, 1, 1), { notes: notes("Only a title", "") }),
      ),
    ).toBe(false)
    expect(
      cp.hasNotes(checkpoint("m", at(2026, 1, 1), { note: "from --note" })),
    ).toBe(true)
  })
})

describe("names and rules", () => {
  const now = new Date(2026, 9, 21, 16, 43, 5)
  it("makes a save name from a title, or the time, never one taken", () => {
    expect(cp.saveNameFor("Before Office 365!", new Set(), now)).toBe(
      "Before-Office-365",
    )
    expect(cp.saveNameFor("  Café crème ", new Set(), now)).toBe("Cafe-creme")
    expect(cp.saveNameFor("", new Set(), now)).toBe("2026-10-21_16-43-05")
    expect(cp.saveNameFor("!!!", new Set(), now)).toBe("2026-10-21_16-43-05")
    expect(cp.saveNameFor("stow", new Set(), now)).toBe("2026-10-21_16-43-05")
    expect(cp.saveNameFor("Clean", new Set(["Clean", "Clean-2"]), now)).toBe(
      "Clean-3",
    )
    for (const title of [
      "x".repeat(200),
      "-leading",
      ".dot",
      "a/b\\c",
      "naïve",
    ]) {
      expect(cp.validSaveName(cp.saveNameFor(title, new Set(), now))).toBe(true)
    }
  })
  it("keeps baselines and goldens from being deleted here, and says why", () => {
    expect(cp.deleteBlocked({ kind: "baseline" })).toBe(
      "checkpoints.keep.baseline",
    )
    expect(cp.deleteBlocked({ kind: "golden" })).toBe("checkpoints.keep.golden")
    expect(cp.deleteBlocked({ kind: "manual" })).toBeNull()
    expect(cp.deleteBlocked({ kind: "auto" })).toBeNull()
    expect(cp.deleteBlocked({ kind: "stow" })).toBeNull()
    expect(cp.deleteBlocked({ kind: "auto", protected: true })).toBe(
      "checkpoints.keep.protected",
    )
    expect(cp.deleteBlocked({ kind: "manual", protected: true })).toBe(
      "checkpoints.keep.protected",
    )
  })
  it("protects only named checkpoints, and names the memory formats that exist without converting any", () => {
    expect(cp.canProtect({ kind: "stow", name: "stow" })).toBe(false)
    expect(cp.canProtect({ kind: "manual", name: "stow" })).toBe(false)
    expect(cp.canProtect({ kind: "auto", name: "auto-1" })).toBe(true)
    expect(cp.formatLabelKey("zstd")).toBe("checkpoints.format.zstd")
    expect(cp.formatLabelKey("mapped")).toBe("checkpoints.format.mapped")
    expect(cp.formatLabelKey("raw")).toBe("checkpoints.format.raw")
    expect(cp.formatLabelKey(undefined)).toBe("checkpoints.format.unknown")
  })
  it("says the most specific reason a checkpoint can't load", () => {
    expect(
      cp.incompatibleReason({ compatible: true, incompatible: [] }),
    ).toBeNull()
    expect(
      cp.incompatibleReason({ compatible: null, incompatible: [] }),
    ).toBeNull()
    expect(
      cp.incompatibleReason({ compatible: false, incompatible: ["display"] }),
    ).toBe("checkpoints.incompatible.display")
    expect(
      cp.incompatibleReason({
        compatible: false,
        incompatible: ["qemu", "base"],
      }),
    ).toBe("checkpoints.incompatible.base")
    expect(cp.incompatibleReason({ compatible: false, incompatible: [] })).toBe(
      "checkpoints.incompatible.other",
    )
  })
})

describe("going back", () => {
  const ctx = {
    live: true,
    now: new Date(2026, 9, 21, 9),
    taken: new Set(["Before-going-back-to-Office"]),
    keepTitle: "Before going back to Office",
  }
  it("loads straight away when asked to", () => {
    expect(cp.goBackSteps("office", false, ctx)).toEqual([
      { verb: "load", name: "office" },
    ])
  })
  it("keeps the present first, under a name not taken, when asked to", () => {
    expect(cp.goBackSteps("office", true, ctx)).toEqual([
      {
        verb: "save",
        name: "Before-going-back-to-Office-2",
        title: "Before going back to Office",
      },
      { verb: "load", name: "office" },
    ])
  })
  it("has nothing to keep when Windows isn't running", () => {
    expect(cp.goBackSteps("office", true, { ...ctx, live: false })).toEqual([
      { verb: "load", name: "office" },
    ])
    expect(cp.goBackConfirm({ live: false })).toEqual({
      body: "checkpoints.goBack.bodyStopped",
      offerSaveFirst: false,
    })
    expect(cp.goBackConfirm({ live: true })).toEqual({
      body: "checkpoints.goBack.bodyLive",
      offerSaveFirst: true,
    })
  })
  it("says plainly, in one short sentence, what happens to this machine, and that no new machine is made", () => {
    expect(t("checkpoints.goBack.title", { name: "Office" })).toBe(
      "Restore “Office”?",
    )
    expect(t("checkpoints.goBack.confirm")).toBe("Restore")
    expect(t("checkpoints.goBack.saveFirst")).toBe("Take Checkpoint First")
    for (const key of [
      "checkpoints.goBack.bodyLive",
      "checkpoints.goBack.bodyStopped",
    ]) {
      const body = t(key)
      expect(body.split(/(?<=\.)\s+/).length).toBe(1)
      expect(body).toContain("This machine")
      expect(body).toContain("replac")
      expect(body).not.toContain("kept")
      expect(body).not.toMatch(/new machine|Go [Bb]ack|save/)
    }
  })
})

type Draft =
  import("../ui/src/features/checkpoints/CheckpointDetails").NoteDraft

function Selected({
  c,
  writes,
}: {
  readonly c: Checkpoint
  readonly writes: [string, Draft][]
}): JSX.Element {
  return (
    <CheckpointDetails
      c={c}
      now={Date.now()}
      busy={false}
      saving="idle"
      onClose={() => undefined}
      onLook={() => undefined}
      onNote={(name, d) => {
        writes.push([name, d])
      }}
      onGoBack={() => undefined}
      onReveal={() => undefined}
      onDelete={() => undefined}
      onProtect={() => undefined}
    />
  )
}

describe("a checkpoint's note", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })

  it("saves an edit still waiting to be written to the checkpoint it was typed for, when another is selected", () => {
    const writes: [string, Draft][] = []
    const a = checkpoint("a", at(2026, 8, 9, 10))
    const b = checkpoint("b", at(2026, 10, 20, 9))
    const host = document.createElement("div")
    document.body.append(host)
    const r = createRoot(host)
    root = r
    act(() => {
      r.render(<Selected c={a} writes={writes} />)
    })
    const text = host.querySelector<HTMLTextAreaElement>(
      "textarea.checkpoint-details__text",
    )
    if (text === null) throw new Error("no notes field")
    act(() => {
      const descriptor = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )
      descriptor?.set?.call(text, "Before the update")
      text.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(writes).toEqual([])
    act(() => {
      r.render(<Selected c={b} writes={writes} />)
    })
    expect(writes).toEqual([
      ["a", { title: "", text: "Before the update", tags: "" }],
    ])
    expect(text.value).toBe("")
  })

  it("keeps what is being typed when the same checkpoint's notes are read again, and starts from a new checkpoint's notes", () => {
    const writes: [string, Draft][] = []
    const notes = (text: string) => ({ title: "", text, tags: [] })
    const a = checkpoint("a", at(2026, 8, 9, 10), { notes: notes("Saved") })
    const host = document.createElement("div")
    document.body.append(host)
    const r = createRoot(host)
    root = r
    act(() => {
      r.render(<Selected c={a} writes={writes} />)
    })
    const text = host.querySelector<HTMLTextAreaElement>(
      "textarea.checkpoint-details__text",
    )
    if (text === null) throw new Error("no notes field")
    expect(text.value).toBe("Saved")
    act(() => {
      const descriptor = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )
      descriptor?.set?.call(text, "Typing")
      text.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => {
      r.render(
        <Selected c={{ ...a, notes: notes("Read again") }} writes={writes} />,
      )
    })
    expect(text.value).toBe("Typing")
    act(() => {
      r.render(
        <Selected
          c={{ ...a, createdAt: at(2026, 8, 10, 10), notes: notes("Newer") }}
          writes={writes}
        />,
      )
    })
    expect(text.value).toBe("Newer")
  })
})

interface PictureProps {
  readonly path: string | null
  readonly version: string
  readonly wanted: boolean
  readonly seen: (string | null)[]
}

function PictureProbe({ path, version, wanted, seen }: PictureProps): null {
  seen.push(usePicture(path, version, wanted))
  return null
}

describe("a checkpoint's picture", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
    delete (window as { __TAURI__?: unknown }).__TAURI__
  })
  const settle = async (): Promise<void> => {
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    })
  }

  it("keeps its picture while it is not wanted, and drops it for another path or version", async () => {
    const asked: string[] = []
    const invoke = (cmd: string, a?: { path?: string }): Promise<unknown> => {
      if (cmd !== "checkpoint_image") return Promise.resolve(null)
      asked.push(a?.path ?? "")
      if (a?.path === "/held.png") return new Promise(() => undefined)
      return Promise.resolve(new ArrayBuffer(4))
    }
    Object.assign(window, { __TAURI__: { core: { invoke } } })
    const seen: (string | null)[] = []
    const host = document.createElement("div")
    document.body.append(host)
    const r = createRoot(host)
    root = r
    const show = (over: Partial<PictureProps> = {}): void => {
      act(() => {
        r.render(
          <PictureProbe
            path="/shown.png"
            version="1"
            wanted
            seen={seen}
            {...over}
          />,
        )
      })
    }
    show()
    await settle()
    const first = seen.at(-1)
    expect(typeof first).toBe("string")
    show({ wanted: false })
    await settle()
    expect(seen.at(-1)).toBe(first ?? "")
    show({ version: "2", wanted: false })
    await settle()
    expect(seen.at(-1)).toBeNull()
    show({ version: "2" })
    await settle()
    expect(typeof seen.at(-1)).toBe("string")
    show({ path: "/held.png", version: "2" })
    await settle()
    expect(seen.at(-1)).toBeNull()
    expect(asked).toEqual(["/shown.png", "/shown.png", "/held.png"])
  })
})

describe("the screenshot look", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const c = checkpoint("a", at(2026, 8, 9, 10), { title: "Office installed" })

  function open(
    onClose: () => void,
    opener: HTMLElement | null = null,
  ): HTMLDialogElement {
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <CheckpointLook
          c={c}
          now={Date.now()}
          opener={opener}
          onClose={onClose}
        />,
      ),
    )
    const dialog = host.querySelector("dialog")
    if (dialog === null) throw new Error("no dialog")
    return dialog
  }

  it("opens as a modal dialog named for the screenshot, and moves focus to its close button", () => {
    const dialog = open(() => undefined)
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute("aria-label")).toBe(
      "Screenshot of Office installed",
    )
    const close = dialog.querySelector("button")
    expect(close?.getAttribute("aria-label")).toBe("Close the screenshot")
    expect(document.activeElement).toBe(close)
  })

  it("closes from its close button, from Escape and from a click on it", () => {
    const onClose = mock(() => undefined)
    const dialog = open(onClose)
    act(() => dialog.querySelector("button")?.click())
    expect(onClose).toHaveBeenCalledTimes(1)
    const cancel = new Event("cancel", { cancelable: true })
    act(() => {
      dialog.dispatchEvent(cancel)
    })
    expect(cancel.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(2)
    act(() => {
      dialog.click()
    })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it("hands focus back to the button that opened it when it closes", () => {
    const opener = document.createElement("button")
    document.body.append(opener)
    opener.focus()
    open(() => undefined, opener)
    expect(document.activeElement).not.toBe(opener)
    act(() => root?.unmount())
    root = null
    expect(document.activeElement).toBe(opener)
  })
})

describe("the confirmation's three choices", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  function render(node: JSX.Element): HTMLElement {
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root?.render(node))
    return host
  }

  it("offers Cancel, Take Checkpoint First and Restore, each doing its own thing", () => {
    const cancel = mock(() => undefined)
    const second = mock(() => undefined)
    const confirm = mock(() => undefined)
    const host = render(
      <ConfirmDialog
        open
        title="Restore “Office installed”?"
        body={<p>Windows returns to exactly how it was.</p>}
        confirmLabel="Restore"
        cancelLabel="Cancel"
        secondaryLabel="Take Checkpoint First"
        onSecondary={second}
        onCancel={cancel}
        onConfirm={confirm}
      />,
    )
    const buttons = [
      ...host.querySelectorAll<HTMLButtonElement>(
        ".confirm-dialog__actions button",
      ),
    ]
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Cancel",
      "Take Checkpoint First",
      "Restore",
    ])
    act(() => buttons[1]?.click())
    act(() => buttons[2]?.click())
    act(() => buttons[0]?.click())
    expect(second).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it("is two choices when there is no third", () => {
    const host = render(
      <ConfirmDialog
        open
        title="Delete “x”?"
        body={<p>gone</p>}
        confirmLabel="Delete"
        tone="danger"
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />,
    )
    const buttons = [
      ...host.querySelectorAll(".confirm-dialog__actions button"),
    ]
    expect(buttons).toHaveLength(2)
    expect(buttons[1]?.className).toContain("btn--destructive")
  })
})

describe("what winvm says", () => {
  it("reads today's list saves --json, and an older winvm's", () => {
    const now = parseSaves(
      JSON.stringify([
        {
          name: "x",
          kind: "manual",
          createdAt: "2026-10-21T10:00:00.000Z",
          bytes: 5,
          format: "zstd",
          compatible: false,
          incompatible: ["display"],
          screenshot: "/h/saves/i/x/screen.png",
          thumbnail: "/h/saves/i/x/thumb.png",
          screenSize: { width: 1920, height: 1200 },
          title: "X",
          notes: {
            title: "X",
            text: "t",
            tags: ["a"],
            updatedAt: "2026-10-21T10:00:00.000Z",
          },
        },
      ]),
    )
    expect(now?.[0]?.thumbnail).toBe("/h/saves/i/x/thumb.png")
    expect(now?.[0]?.incompatible).toEqual(["display"])
    const old = parseSaves(
      JSON.stringify([
        {
          name: "y",
          kind: "auto",
          createdAt: "2026-10-21T10:00:00.000Z",
          bytes: 5,
          compatible: true,
        },
      ]),
    )
    expect(old?.[0]).toMatchObject({
      title: null,
      screenshot: null,
      thumbnail: null,
      notes: null,
      incompatible: [],
    })
  })
  it("reads a note, its absence, and a failure apart", () => {
    expect(
      parseNote('{"title":"T","text":"x","tags":[],"updatedAt":"z"}')?.title,
    ).toBe("T")
    expect(parseNote("null")).toBeNull()
    expect(parseNote("nonsense")).toBeUndefined()
  })
  it("turns a draft into the note's fields and back", () => {
    expect(tagsOf(" a, b ,, a,c ")).toEqual(["a", "b", "c"])
    expect(draftOf(null)).toEqual({ title: "", text: "", tags: "" })
    expect(draftOf({ title: "T", text: "md", tags: ["a", "b"] })).toEqual({
      title: "T",
      text: "md",
      tags: "a, b",
    })
  })
})

describe("settings", () => {
  it("falls back to the defaults for anything missing or broken", () => {
    expect(parseSettings(null)).toEqual({
      showAutomatic: true,
      zoom: null,
      layouts: {},
    })
    expect(parseSettings({ showAutomatic: false, zoom: 0.5 })).toEqual({
      showAutomatic: false,
      zoom: 0.5,
      layouts: {},
    })
    expect(parseSettings({ showAutomatic: "yes", zoom: -1 })).toEqual({
      showAutomatic: true,
      zoom: null,
      layouts: {},
    })
    expect(parseSettings("nonsense")).toEqual({
      showAutomatic: true,
      zoom: null,
      layouts: {},
    })
  })

  it("keeps where cards were moved, per machine, and drops what isn't sound", () => {
    const layouts = {
      "work-pc": { b: { x: 40, y: -12.5 } },
      other: { c: { x: 1, y: 2 } },
    }
    expect(parseSettings({ layouts }).layouts).toEqual(layouts)
    expect(parseSettings({ layouts: "no" }).layouts).toEqual({})
    expect(
      parseSettings({ layouts: { "work-pc": { b: { x: "far", y: 0 } } } })
        .layouts,
    ).toEqual({})
    expect(parseSettings({ showAutomatic: false, zoom: 2 }).layouts).toEqual({})
  })

  it("go through `winvm settings --section checkpoints`, the file's one writer", async () => {
    const calls: string[][] = []
    let stored: unknown = null
    const invoke = (cmd: string, a: { args: string[] }): Promise<unknown> => {
      if (cmd !== "winvm") return Promise.reject(new Error(`unexpected ${cmd}`))
      calls.push(a.args)
      const set = a.args.find((x) => x.startsWith("--set="))
      if (set !== undefined) stored = JSON.parse(set.slice("--set=".length))
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify(stored),
        stderr: "",
      })
    }
    Object.assign(window, { __TAURI__: { core: { invoke } } })
    try {
      expect(await loadSettings()).toEqual({
        showAutomatic: true,
        zoom: null,
        layouts: {},
      })
      await saveSettings({
        showAutomatic: false,
        zoom: 2,
        layouts: { m: { b: { x: 3, y: 4 } } },
      })
      expect(await loadSettings()).toEqual({
        showAutomatic: false,
        zoom: 2,
        layouts: { m: { b: { x: 3, y: 4 } } },
      })
      expect(calls[0]).toEqual(["settings", "--section", "checkpoints"])
      expect(calls[1]).toEqual([
        "settings",
        "--section",
        "checkpoints",
        '--set={"showAutomatic":false,"zoom":2,"layouts":{"m":{"b":{"x":3,"y":4}}}}',
      ])
    } finally {
      delete (window as { __TAURI__?: unknown }).__TAURI__
    }
  })
})

describe("moved cards", () => {
  const base = cp.layoutTimeline(list, 16 / 10)

  it("leaves the layout as it was when nothing is moved, or what moved isn't there", () => {
    expect(cp.placeCards(base, {})).toBe(base)
    expect(cp.placeCards(base, { gone: { x: 10, y: 10 } })).toBe(base)
    expect(cp.placeCards(base, { b: { x: 0, y: 0 } })).toBe(base)
  })

  it("moves a card by its offset from its slot, and nothing else", () => {
    const placed = cp.placeCards(base, { b: { x: 500, y: -90 } })
    const was = base.cards.get("b")
    const now = placed.cards.get("b")
    expect(now?.x).toBe((was?.x ?? 0) + 500)
    expect(now?.y).toBe((was?.y ?? 0) - 90)
    expect(now?.width).toBe(was?.width)
    expect(placed.cards.get("c")).toEqual(base.cards.get("c"))
    expect(placed.days).toBe(base.days)
    expect(placed.now).toBe(base.now)
    expect(placed.order).toBe(base.order)
  })

  it("grows the bounds to hold a card moved out of them, and its caption", () => {
    const placed = cp.placeCards(base, { b: { x: 9000, y: 4000 } })
    const b = placed.cards.get("b")
    expect(placed.bounds.x + placed.bounds.width).toBeGreaterThanOrEqual(
      (b?.x ?? 0) + (b?.width ?? 0),
    )
    expect(placed.bounds.y + placed.bounds.height).toBeGreaterThanOrEqual(
      (b?.y ?? 0) + (b?.height ?? 0) + cp.CAPTION_ROOM,
    )
    expect(cp.placeCards(base, { b: { x: 1, y: 1 } }).bounds).toEqual(
      base.bounds,
    )
  })
})

describe("a card's words", () => {
  it("thin out as the card gets small on screen: time, kind, size and note, then the name, then nothing but the picture", () => {
    expect(levelFor(FULL_WIDTH)).toBe("full")
    expect(levelFor(FULL_WIDTH - 1)).toBe("name")
    expect(levelFor(NAME_WIDTH)).toBe("name")
    expect(levelFor(NAME_WIDTH - 1)).toBe("picture")
  })

  it("never draw smaller than they read: a card's scale up close, the least that reads when far out", () => {
    expect(textScale(0.8, 2)).toBeCloseTo(0.8, 6)
    for (const zoom of [0.5, 0.3, 0.1]) {
      expect(textScale(0.7, zoom) * zoom).toBeGreaterThanOrEqual(
        MIN_TEXT - 1e-9,
      )
    }
  })
})

describe("the control bar", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const noop = (): void => undefined
  function bar(
    over: Partial<import("react").ComponentProps<typeof ControlBar>> = {},
  ): { host: HTMLElement; calls: Record<string, ReturnType<typeof mock>> } {
    const calls = {
      onNew: mock(noop),
      onNewest: mock(noop),
      onToggleAutomatic: mock(noop),
      onDone: mock(noop),
      onSearchToggle: mock(noop),
      onReset: mock(noop),
      onSectionTool: mock(noop),
    }
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <ControlBar
          live
          busy={false}
          creating={false}
          showAutomatic
          searchOpen={false}
          query=""
          inputRef={{ current: null }}
          matchCount={0}
          onAutomaticHint={noop}
          onSearchFocus={noop}
          onSearchBlur={noop}
          onQuery={noop}
          onSearchKey={noop}
          arranged={false}
          sectionTool={false}
          {...calls}
          {...over}
        />,
      ),
    )
    return { host, calls }
  }
  const named = (host: HTMLElement, name: string): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)

  it("is one labelled group of buttons that each have a name and a tooltip", () => {
    const { host } = bar()
    expect(host.querySelector("nav")?.getAttribute("aria-label")).toBe(
      "Checkpoint controls",
    )
    const buttons = [...host.querySelectorAll("button")]
    expect(buttons.length).toBeGreaterThanOrEqual(6)
    for (const b of buttons) {
      expect(
        (b.getAttribute("aria-label") ?? b.textContent).length,
      ).toBeGreaterThan(0)
      expect(b.getAttribute("title") ?? b.textContent).not.toBe("")
    }
    expect(host.textContent).not.toContain("⌘F)")
    expect(host.querySelector("input")?.getAttribute("placeholder")).toBe(
      "Search names and notes",
    )
  })

  it("keeps search to a magnifier until it is used, and takes no Tab stop while folded", () => {
    const folded = bar()
    expect(
      folded.host
        .querySelector(".checkpoints__search")
        ?.getAttribute("data-open"),
    ).toBe("false")
    expect(folded.host.querySelector("input")?.getAttribute("tabindex")).toBe(
      "-1",
    )
    act(() => root?.unmount())
    document.body.replaceChildren()
    const open = bar({ searchOpen: true })
    expect(
      open.host
        .querySelector(".checkpoints__search")
        ?.getAttribute("data-open"),
    ).toBe("true")
    expect(open.host.querySelector("input")?.getAttribute("tabindex")).toBe("0")
    act(() => root?.unmount())
    document.body.replaceChildren()
    expect(
      bar({ query: "office" })
        .host.querySelector(".checkpoints__search")
        ?.getAttribute("data-open"),
    ).toBe("true")
  })

  it("is one rounded field with the magnifier as its leading icon, and the field before the other controls", () => {
    const { host } = bar({ searchOpen: true })
    const box = host.querySelector(".checkpoints__search-box")
    expect(box?.firstElementChild?.getAttribute("aria-label")).toBe(
      "Search checkpoints",
    )
    expect(box?.firstElementChild?.getAttribute("aria-expanded")).toBe("true")
    expect(box?.querySelector("input")).not.toBeNull()
    expect(
      host.querySelector(".checkpoints__search + .checkpoints__bar-rest"),
    ).not.toBeNull()
    expect(named(host, "Clear search")).toBeNull()
  })

  it("clears with an x once it has words, keeping the cursor in the field, and says how many match", () => {
    const onQuery = mock(noop)
    const { host } = bar({ query: "office", matchCount: 2, onQuery })
    act(() => named(host, "Clear search")?.click())
    expect(onQuery).toHaveBeenCalledWith("")
    expect(document.activeElement).toBe(host.querySelector("input"))
    const status = host.querySelector(".checkpoints__search [role=status]")
    expect(status?.textContent).toBe("2 checkpoints match")
    act(() => root?.unmount())
    document.body.replaceChildren()
    const none = bar({ query: "zzz", matchCount: 0 })
    expect(
      none.host.querySelector(".checkpoints__search [role=status]")
        ?.textContent,
    ).toBe("No checkpoints match")
    expect(
      none.host
        .querySelector(".checkpoints__search")
        ?.getAttribute("data-empty"),
    ).toBe("true")
    act(() => root?.unmount())
    document.body.replaceChildren()
    expect(
      bar().host.querySelector(".checkpoints__search [role=status]")
        ?.textContent,
    ).toBe("")
  })

  it("names the button for the newest plainly, with a target glyph rather than a download arrow", () => {
    const { host } = bar()
    const newest = named(host, "Newest")
    expect(newest?.getAttribute("title")).toBe("Newest")
    expect(newest?.querySelector("circle")).not.toBeNull()
    expect(newest?.querySelector("path[d*='m6 11']")).toBeNull()
  })

  it("makes Automatic a pressed icon button, and New says why it can't be used", () => {
    const { host, calls } = bar({ showAutomatic: false, live: false })
    const auto = named(host, "Automatic checkpoints")
    expect(auto?.getAttribute("aria-pressed")).toBe("false")
    expect(auto?.textContent).toBe("")
    act(() => auto?.click())
    expect(calls.onToggleAutomatic).toHaveBeenCalledTimes(1)
    const fresh = named(host, "New Checkpoint")
    expect(fresh?.disabled).toBe(true)
    expect(fresh?.getAttribute("title")).toBe(
      "Start Windows to take a checkpoint",
    )
    expect(fresh?.textContent).toBe("New")
  })

  it("jumps to the newest, takes a checkpoint, finishes, and resets only once something is moved", () => {
    const { host, calls } = bar()
    act(() => named(host, "Newest")?.click())
    act(() => named(host, "New Checkpoint")?.click())
    act(() =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Done")
        ?.click(),
    )
    expect(calls.onNewest).toHaveBeenCalledTimes(1)
    expect(calls.onNew).toHaveBeenCalledTimes(1)
    expect(calls.onDone).toHaveBeenCalledTimes(1)
    expect(named(host, "Reset layout")?.disabled).toBe(true)
    act(() => root?.unmount())
    document.body.replaceChildren()
    const moved = bar({ arranged: true })
    expect(named(moved.host, "Reset layout")?.disabled).toBe(false)
    act(() => named(moved.host, "Reset layout")?.click())
    expect(moved.calls.onReset).toHaveBeenCalledTimes(1)
  })

  it("keeps the zoom out of the bar: Reset layout stays, the zoom is its own control", () => {
    const { host } = bar()
    expect(host.querySelector(".checkpoints__zoom")).toBeNull()
    for (const gone of [
      "Zoom out (⌘−)",
      "Zoom in (⌘+)",
      "Show all checkpoints (⌘0)",
    ])
      expect(named(host, gone)).toBeNull()
    expect(named(host, "Reset layout")).not.toBeNull()
  })
})

describe("the checkpoint's panel", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const noop = (): void => undefined
  const notes = (
    over: Partial<NonNullable<Checkpoint["notes"]>> = {},
  ): NonNullable<Checkpoint["notes"]> => ({
    title: "Office installed",
    text: "Signed in.",
    tags: ["office"],
    ...over,
  })
  function panel(
    c: Checkpoint,
    over: Partial<
      import("react").ComponentProps<typeof CheckpointDetails>
    > = {},
  ): {
    host: HTMLElement
    onNote: Mock<(name: string, draft: Draft) => void>
    onClose: ReturnType<typeof mock>
  } {
    const onNote = mock((_name: string, _draft: Draft): void => undefined)
    const onClose = mock(noop)
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <CheckpointDetails
          c={c}
          now={Date.parse("2026-10-22T20:00:00Z")}
          busy={false}
          saving="idle"
          onClose={onClose}
          onLook={noop}
          onNote={onNote}
          onGoBack={noop}
          onReveal={noop}
          onDelete={noop}
          onProtect={noop}
          {...over}
        />,
      ),
    )
    return { host, onNote, onClose }
  }
  const type = (
    el: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ): void => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
    act(() => {
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value)
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const press = (el: Element, key: string): void => {
    act(() => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      )
    })
  }
  const titleButton = (host: HTMLElement): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>(
      "button.checkpoint-details__title-field",
    )
  const titleInput = (host: HTMLElement): HTMLInputElement | null =>
    host.querySelector<HTMLInputElement>(".checkpoint-details__title input")
  const withNotes = checkpoint("office", at(2026, 10, 22, 14), {
    notes: notes(),
    bytes: 7.8 * 1024 ** 3,
  })

  it("names the checkpoint once, at the top, as text that is edited where it stands", () => {
    const { host } = panel(withNotes)
    expect(titleButton(host)?.textContent).toBe("Office installed")
    expect(titleButton(host)?.getAttribute("title")).toBe("Rename (F2)")
    expect(host.querySelectorAll("label").length).toBe(0)
    expect(host.textContent.split("Office installed").length).toBe(2)
    expect(
      host.querySelectorAll(".checkpoint-details__title input").length,
    ).toBe(0)
  })

  it("keeps a new title on Return, and writes it at once", () => {
    const { host, onNote } = panel(withNotes)
    act(() => titleButton(host)?.click())
    const field = titleInput(host)
    expect(field?.value).toBe("Office installed")
    expect(field?.getAttribute("aria-label")).toBe("Title")
    type(field as HTMLInputElement, "Office and Teams")
    press(field as HTMLInputElement, "Enter")
    expect(onNote).toHaveBeenCalledTimes(1)
    expect(onNote.mock.calls[0]?.[1]).toEqual({
      title: "Office and Teams",
      text: "Signed in.",
      tags: "office",
    })
    expect(titleButton(host)?.textContent).toBe("Office and Teams")
  })

  it("puts the title back on Escape, and Escape there does not close the panel", () => {
    const { host, onNote, onClose } = panel(withNotes)
    act(() => titleButton(host)?.click())
    type(titleInput(host) as HTMLInputElement, "Something else")
    press(titleInput(host) as HTMLInputElement, "Escape")
    expect(onNote).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(titleButton(host)?.textContent).toBe("Office installed")
  })

  it("keeps the title when the field is left", () => {
    const { host, onNote } = panel(withNotes)
    act(() => titleButton(host)?.click())
    const field = titleInput(host) as HTMLInputElement
    field.focus()
    type(field, "After a pause")
    act(() => {
      field.blur()
    })
    expect(onNote.mock.calls[0]?.[1].title).toBe("After a pause")
  })

  it("says why a title can't be kept, inline, and keeps the field", () => {
    const { host, onNote } = panel(withNotes)
    act(() => titleButton(host)?.click())
    const field = titleInput(host) as HTMLInputElement
    type(field, "x".repeat(CHECKPOINT_TITLE_MAX + 1))
    press(field, "Enter")
    expect(host.querySelector("[role=alert]")?.textContent).toBe(
      "Keep it to 120 characters or fewer.",
    )
    expect(field.getAttribute("aria-invalid")).toBe("true")
    expect(titleInput(host)).not.toBeNull()
    expect(onNote).not.toHaveBeenCalled()
    type(field, "A short one")
    expect(host.querySelector("[role=alert]")).toBeNull()
  })

  it("empties a title back to the name, and says so while the field is empty", () => {
    const { host, onNote } = panel(withNotes)
    act(() => titleButton(host)?.click())
    const field = titleInput(host) as HTMLInputElement
    type(field, "")
    expect(host.textContent).toContain("Leave it empty to use “office”.")
    press(field, "Enter")
    expect(onNote.mock.calls[0]?.[1].title).toBe("")
    expect(titleButton(host)?.textContent).toBe("office")
  })

  it("shows the note as quiet text with a placeholder, and saves it after a pause, with no Save button", async () => {
    const { host, onNote } = panel(checkpoint("plain", at(2026, 10, 22, 14)))
    const note = host.querySelector("textarea") as HTMLTextAreaElement
    expect(note.getAttribute("placeholder")).toBe("Add a note")
    expect(note.getAttribute("aria-label")).toBe("Notes")
    expect(
      [...host.querySelectorAll("button")].some((b) =>
        /save/i.test(b.textContent),
      ),
    ).toBe(false)
    type(note, "Before the driver update")
    expect(onNote).not.toHaveBeenCalled()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900))
    })
    expect(onNote).toHaveBeenCalledTimes(1)
    expect(onNote.mock.calls[0]?.[1].text).toBe("Before the driver update")
  })

  it("puts the note back on Escape, and saves it as it was", async () => {
    const { host, onNote, onClose } = panel(withNotes)
    const note = host.querySelector("textarea") as HTMLTextAreaElement
    note.focus()
    type(note, "Typed, then thought better of")
    press(note, "Escape")
    expect(note.value).toBe("Signed in.")
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900))
    })
    expect(onNote).not.toHaveBeenCalled()
  })

  it("says a failed save quietly, under the actions", () => {
    const { host } = panel(withNotes, { saving: "failed" })
    const status = host.querySelector("footer [role=status]")
    expect(status?.textContent).toBe("Notes weren't saved")
    expect(status?.getAttribute("data-failed")).toBe("true")
  })

  it("lists only what is more as rows: the tags, editable; no save name, nothing the caption already says", () => {
    const { host } = panel(withNotes)
    const rows = [...host.querySelectorAll(".checkpoint-details__prop")].map(
      (r) => r.querySelector("dt")?.textContent,
    )
    expect(rows).toEqual(["Tags", t("checkpoints.fact.format")])
    const tags = host.querySelector<HTMLInputElement>(
      ".checkpoint-details__prop input",
    )
    expect(tags?.value).toBe("office")
    expect(tags?.getAttribute("aria-label")).toBe("Tags")
    for (const gone of [
      "Loads here",
      "Name in winvm",
      "Save name",
      "Copy save name",
    ])
      expect(host.textContent).not.toContain(gone)
    expect(host.querySelector("[aria-label='Copy save name']")).toBeNull()
  })

  it("mirrors the card's caption plate: the picture first, then title, when, kind and size, one break, note, properties, actions", () => {
    const { host } = panel(withNotes)
    const aside = host.querySelector("aside") as HTMLElement
    expect(aside.querySelector("header")).toBeNull()
    const order = [
      ".checkpoint-details__picture",
      ".checkpoint-details__title",
      ".checkpoint-details__when",
      ".checkpoint-details__facts",
      "hr",
      "textarea",
      ".checkpoint-details__props",
      "footer",
    ]
    const all = [...aside.querySelectorAll("*")]
    const positions = order.map((sel) =>
      all.indexOf(aside.querySelector(sel) as Element),
    )
    expect(positions.every((i) => i >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((x, y) => x - y))
    expect(aside.querySelectorAll("hr").length).toBe(1)
    expect(aside.querySelector("hr")?.previousElementSibling?.className).toBe(
      "checkpoint-details__facts",
    )
    expect(
      aside.querySelector("hr")?.nextElementSibling?.tagName.toLowerCase(),
    ).toBe("textarea")
    expect(aside.firstElementChild?.getAttribute("aria-label")).toBe("Close")
    expect(
      aside.querySelector(".checkpoint-details__scroll")?.firstElementChild
        ?.className,
    ).toBe("checkpoint-details__figure")
    expect(
      aside.querySelector(".checkpoint-details__figure")?.firstElementChild
        ?.className,
    ).toBe("checkpoint-details__picture")
    const when =
      host.querySelector(".checkpoint-details__when")?.textContent ?? ""
    expect(when).toMatch(/2:00 PM/)
    expect(
      [
        ...(host.querySelector(".checkpoint-details__facts")?.children ?? []),
      ].map((e) => e.className),
    ).toEqual(["checkpoint-details__kind", "checkpoint-details__size"])
    expect(host.textContent.split(when).length).toBe(2)
    expect(host.textContent.split("7.8 GiB").length).toBe(2)
  })

  it("says what the size is on hover, in one line, in the panel and on the card", () => {
    const { host } = panel(withNotes)
    const tip =
      host.querySelector(".checkpoint-details__size")?.getAttribute("title") ??
      ""
    expect(tip).toBe("Disk space on your Mac, at most: checkpoints share space")
    expect(tip).not.toContain("\n")
  })

  it("shows no save name whether or not there is a title of its own, and the title once", () => {
    for (const c of [
      withNotes,
      checkpoint("stow", at(2026, 10, 22, 14), { title: "stow" }),
      checkpoint("plain", at(2026, 10, 22, 14)),
    ]) {
      const { host } = panel(c)
      expect(host.querySelector(".checkpoint-details__prop--name")).toBeNull()
      expect(host.textContent).not.toContain("Save name")
      expect(
        host.textContent.split(titleButton(host)?.textContent ?? "?").length,
      ).toBe(2)
      act(() => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it("shows the folder in Finder from a button in the actions, and restores from a rewind button", () => {
    const onReveal = mock(noop)
    const onGoBack = mock(noop)
    const { host } = panel(withNotes, { onReveal, onGoBack })
    const folder = host.querySelector<HTMLButtonElement>(
      "footer button[aria-label='Show in Finder']",
    )
    expect(folder?.getAttribute("title")).toBe("Show in Finder")
    expect(folder?.querySelector("svg")).not.toBeNull()
    act(() => folder?.click())
    expect(onReveal).toHaveBeenCalledTimes(1)
    const restore = host.querySelector<HTMLButtonElement>(
      "footer button[aria-label='Restore this checkpoint']",
    )
    expect(restore?.textContent).toBe("")
    expect(restore?.getAttribute("title")).toBe("Restore this checkpoint")
    expect(restore?.querySelector("svg")).not.toBeNull()
    expect(restore?.querySelectorAll("polygon").length).toBe(2)
    act(() => restore?.click())
    expect(onGoBack).toHaveBeenCalledTimes(1)
  })

  it("says nothing about restoring when a checkpoint can go back here", () => {
    for (const compatible of [true, null]) {
      const { host } = panel(
        checkpoint("ok", at(2026, 10, 22, 14), { compatible }),
      )
      expect(host.querySelector(".checkpoint-details__banner")).toBeNull()
      expect(host.textContent).not.toContain("Can't restore")
      const restore = host.querySelector<HTMLButtonElement>(
        "button[aria-label='Restore this checkpoint']",
      )
      expect(restore?.disabled).toBe(false)
      expect(restore?.getAttribute("title")).toBe("Restore this checkpoint")
      act(() => root?.unmount())
      document.body.replaceChildren()
    }
  })

  it("says it can't be restored in one line across the picture's foot, the whole reason on hover and in the Restore button's description", () => {
    const { host } = panel(
      checkpoint("q", at(2026, 10, 21, 12), {
        compatible: false,
        incompatible: ["qemu"],
      }),
    )
    const banner = host.querySelector<HTMLElement>(
      ".checkpoint-details__banner",
    )
    const full =
      "It was made with a different version of QEMU, so it can't be restored on this machine."
    expect(banner?.firstElementChild?.tagName.toLowerCase()).toBe("svg")
    expect(banner?.querySelector("span:not([hidden])")?.textContent).toBe(
      "Can't restore · Wrong QEMU version",
    )
    expect(banner?.getAttribute("title")).toBe(full)
    expect(banner?.parentElement?.className).toBe("checkpoint-details__figure")
    expect(banner?.previousElementSibling?.className).toBe(
      "checkpoint-details__picture",
    )
    expect(
      host
        .querySelector(".checkpoint-details__plate")
        ?.contains(banner ?? null),
    ).toBe(false)
    expect(host.querySelector(".checkpoint-details__status")).toBeNull()
    expect(host.textContent).not.toContain("Loads here")
    const restore = host.querySelector<HTMLButtonElement>(
      "button[aria-label='Restore this checkpoint']",
    )
    expect(restore?.disabled).toBe(true)
    expect(restore?.getAttribute("title")).toBe(full)
    expect(
      host.querySelector(
        `[id="${restore?.getAttribute("aria-describedby") ?? ""}"]`,
      )?.textContent,
    ).toBe(full)
  })

  it("has a short, plain phrase and a whole sentence for every reason a checkpoint can't be restored", () => {
    for (const part of [
      "display",
      "base",
      "hardware",
      "firmware",
      "qemu",
      "other",
    ]) {
      const reason = cp.incompatibleReason({
        compatible: false,
        incompatible: part === "other" ? [] : [part],
      })
      expect(reason).not.toBeNull()
      const key = shortReason(reason as string)
      expect(t(key)).not.toBe(key)
      expect(t(key).length).toBeLessThan(40)
      expect(t(key)).toMatch(/^(Wrong|Incompatible) /)
      expect(t(reason as string)).toContain("can't be restored on this machine")
      expect(`${t(key)}${t(reason as string)}`).not.toMatch(/load/i)
    }
  })

  it("says what each kind of checkpoint is, in the same words on the card and in the panel, and in a sentence", () => {
    const words: Record<string, [string, string]> = {
      manual: [
        "Taken by you",
        "You took this one yourself, with New Checkpoint.",
      ],
      auto: ["Saved while idle", "Taken automatically while Windows sat idle."],
      baseline: [
        "Fresh install",
        "Taken the first time this machine started, once Windows had finished setting up and before you changed anything.",
      ],
      stow: ["Saved on suspend", "Taken when Windows was suspended."],
      golden: [
        "Test starting point",
        "A quiet moment saved so automated tests can start from the same state every time.",
      ],
    }
    for (const [kind, [label, sentence]] of Object.entries(words)) {
      const { host } = panel(checkpoint("k", at(2026, 10, 22, 14), { kind }))
      const chip = host.querySelector(".checkpoint-details__kind")
      expect(chip?.textContent).toBe(label)
      expect(chip?.getAttribute("title")).toBe(sentence)
      expect(host.querySelector(".checkpoint-details__kind-note")).toBeNull()
      act(() => root?.unmount())
      document.body.replaceChildren()
      expect(kindLabel(kind)).toBe(label)
      expect(kindTip(kind)).toBe(sentence)
      expect(`${label} ${sentence}`).not.toMatch(
        /stow|pristine|golden|baseline|auto\b/i,
      )
    }
  })

  const protectButton = (host: HTMLElement): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>(
      ".checkpoint-details__protection button",
    )

  it("offers to protect an ordinary checkpoint, and shows how its memory is stored", () => {
    const onProtect = mock((_: boolean) => undefined)
    const { host } = panel(
      checkpoint("a", at(2026, 10, 21), { format: "zstd" }),
      { onProtect },
    )
    const control = protectButton(host)
    expect(control?.textContent).toBe(t("checkpoints.protect"))
    expect(control?.disabled).toBe(false)
    expect(control?.getAttribute("aria-pressed")).toBe("false")
    act(() => control?.click())
    expect(onProtect).toHaveBeenCalledWith(true)
    expect(
      host.querySelector(".checkpoint-details__props")?.textContent,
    ).toContain(t("checkpoints.format.zstd"))
  })

  it("unprotects on request, refuses Delete while protected, and still restores", () => {
    const onProtect = mock((_: boolean) => undefined)
    const { host } = panel(
      checkpoint("locked", at(2026, 10, 21), {
        kind: "auto",
        protected: true,
        format: "mapped",
      }),
      { onProtect },
    )
    const del = host.querySelector<HTMLButtonElement>(
      ".checkpoint-details__delete",
    )
    expect(del?.disabled).toBe(true)
    expect(del?.title).toBe(t("checkpoints.keep.protected"))
    expect(
      host.querySelector<HTMLButtonElement>(".checkpoint-details__restore")
        ?.disabled,
    ).toBe(false)
    const control = protectButton(host)
    expect(control?.textContent).toBe(t("checkpoints.unprotect"))
    expect(control?.getAttribute("aria-pressed")).toBe("true")
    act(() => control?.click())
    expect(onProtect).toHaveBeenCalledWith(false)
    expect(
      host.querySelector(".checkpoint-details__props")?.textContent,
    ).toContain(t("checkpoints.format.mapped"))
  })

  it("can't protect the suspended session, and says why without another line of copy", () => {
    const onProtect = mock((_: boolean) => undefined)
    const { host } = panel(
      checkpoint("stow", at(2026, 10, 21), { kind: "stow" }),
      { onProtect },
    )
    const control = protectButton(host)
    expect(control?.disabled).toBe(true)
    expect(
      host
        .querySelector(".checkpoint-details__protection")
        ?.getAttribute("title"),
    ).toBe(t("checkpoints.protectStow"))
    expect(
      document.getElementById(control?.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(t("checkpoints.protectStow"))
    act(() => control?.click())
    expect(onProtect).not.toHaveBeenCalled()
  })

  it("waits for other work before changing protection", () => {
    const onProtect = mock((_: boolean) => undefined)
    const { host } = panel(checkpoint("a", at(2026, 10, 21)), {
      onProtect,
      busy: true,
    })
    expect(protectButton(host)?.disabled).toBe(true)
  })

  it("keeps Delete separate from the folder and Restore buttons, each with its icon (Delete with its word)", () => {
    const { host } = panel(withNotes)
    const buttons = [...host.querySelectorAll("footer button")]
    expect(buttons.map((b) => b.textContent)).toEqual(["Delete…", "", ""])
    expect(buttons.every((b) => b.querySelector("svg") !== null)).toBe(true)
  })
})

describe("the details layer", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const noop = (): void => undefined
  const A = checkpoint("a", at(2026, 10, 22, 14), { title: "First" })
  const B = checkpoint("b", at(2026, 10, 22, 15), { title: "Second" })
  const host = document.createElement("div")
  function mount(): (
    c: Checkpoint | undefined,
    onNote?: (name: string, d: unknown) => void,
  ) => void {
    document.body.replaceChildren(host)
    root = createRoot(host)
    return (c, onNote = noop) => {
      act(() =>
        root?.render(
          <CheckpointDetailsLayer
            c={c}
            now={Date.parse("2026-10-22T20:00:00Z")}
            busy={false}
            saving="idle"
            onClose={noop}
            onLook={noop}
            onNote={onNote}
            onGoBack={noop}
            onReveal={noop}
            onDelete={noop}
            onProtect={noop}
          />,
        ),
      )
    }
  }
  const aside = (): HTMLElement | null =>
    host.querySelector<HTMLElement>("aside.checkpoint-details")
  const wait = (ms: number): Promise<void> =>
    act(async () => void (await new Promise((r) => setTimeout(r, ms))))

  it("is not in the page while nothing is selected, and opens, drawn closed first, then moved", () => {
    const show = mount()
    show(undefined)
    expect(aside()).toBeNull()
    show(A)
    expect(aside()?.getAttribute("data-state")).toBe("open")
    expect(aside()?.getAttribute("aria-label")).toBe("Checkpoint First")
  })

  it("moves focus into the panel when it opens", () => {
    const show = mount()
    show(A)
    expect(document.activeElement).toBe(aside())
  })

  it("stays in the page while it eases out, takes no focus or clicks then, and goes when the ease is done", async () => {
    const show = mount()
    show(A)
    show(undefined)
    expect(aside()?.getAttribute("data-state")).toBe("closed")
    expect((aside() as HTMLElement & { inert?: boolean }).inert).toBe(true)
    expect(aside()?.textContent).toContain("First")
    await wait(PANEL_EXIT_MS - 80)
    expect(aside()).not.toBeNull()
    await wait(160)
    expect(aside()).toBeNull()
  })

  it("gives focus back to the checkpoint's card when it closes from inside", () => {
    document.body.replaceChildren(host)
    const card = document.createElement("div")
    card.className = "checkpoint"
    card.dataset.name = "a"
    const hit = document.createElement("button")
    hit.className = "checkpoint__hit"
    card.append(hit)
    document.body.append(card)
    const show = mount()
    document.body.append(card)
    show(A)
    expect(document.activeElement).toBe(aside())
    show(undefined)
    expect(document.activeElement).toBe(hit)
  })

  it("leaves focus alone when it was somewhere else", () => {
    const show = mount()
    const other = document.createElement("input")
    document.body.append(other)
    show(A)
    other.focus()
    show(undefined)
    expect(document.activeElement).toBe(other)
  })

  it("does not stack or flicker when selected, let go and selected again", async () => {
    const show = mount()
    show(A)
    show(undefined)
    show(A)
    expect(host.querySelectorAll("aside.checkpoint-details").length).toBe(1)
    expect(aside()?.getAttribute("data-state")).toBe("open")
    expect((aside() as HTMLElement & { inert?: boolean }).inert).toBe(false)
    await wait(PANEL_EXIT_MS + 120)
    expect(aside()?.getAttribute("data-state")).toBe("open")
  })

  it("changes in place for another checkpoint, without opening again", () => {
    const show = mount()
    show(A)
    const first = aside()
    first?.setAttribute("data-mark", "same")
    show(B)
    expect(aside()).toBe(first)
    expect(aside()?.getAttribute("data-mark")).toBe("same")
    expect(aside()?.getAttribute("data-state")).toBe("open")
    expect(aside()?.getAttribute("aria-label")).toBe("Checkpoint Second")
    expect(
      aside()?.querySelector(".checkpoint-details__title-field")?.textContent,
    ).toBe("Second")
  })

  it("writes a note for the checkpoint it was showing, even after the selection has gone", async () => {
    const calls: [string, unknown][] = []
    const show = mount()
    show(A, (name, d) => void calls.push([name, d]))
    const note = aside()?.querySelector("textarea") as HTMLTextAreaElement
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )
    act(() => {
      descriptor?.set?.call(note, "Typed as it was let go")
      note.dispatchEvent(new Event("input", { bubbles: true }))
    })
    show(undefined, (name, d) => void calls.push([name, d]))
    await wait(PANEL_EXIT_MS + 200)
    expect(calls.map((c) => c[0])).toEqual(["a"])
  })

  it("is a cut, with no ease out, under reduced motion", async () => {
    const before = globalThis.matchMedia
    globalThis.matchMedia = ((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
    })) as typeof matchMedia
    try {
      const show = mount()
      show(A)
      show(undefined)
      await wait(20)
      expect(aside()).toBeNull()
    } finally {
      globalThis.matchMedia = before
    }
  })
})

describe("the zoom control", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const noop = (): void => undefined
  const rect = (
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): DOMRect => ({
    left,
    top,
    right,
    bottom,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    toJSON: noop,
  })
  function zoomControl(zoom = 0.5): {
    group: () => HTMLElement
    render: (zoom: number) => void
    calls: Record<"out" | "in" | "fit", ReturnType<typeof mock>>
  } {
    const calls = { out: mock(noop), in: mock(noop), fit: mock(noop) }
    const host = document.createElement("div")
    document.body.append(host)
    host.getBoundingClientRect = () => rect(0, 0, 1000, 700)
    root = createRoot(host)
    const render = (z: number): void => {
      act(() =>
        root?.render(
          <ZoomControl
            zoom={z}
            onZoomOut={calls.out}
            onZoomIn={calls.in}
            onFit={calls.fit}
          />,
        ),
      )
    }
    render(zoom)
    const group = (): HTMLElement =>
      host.querySelector<HTMLElement>(".checkpoints__zoom") as HTMLElement
    group().getBoundingClientRect = () => rect(16, 650, 210, 684)
    Object.defineProperty(group(), "offsetParent", { value: host })
    return { group, render, calls }
  }
  const move = (x: number, y: number): void => {
    act(() => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: x, clientY: y }),
      )
    })
  }
  const shown = (g: HTMLElement): string | null => g.getAttribute("data-shown")
  const rest = async (): Promise<void> => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ZOOM_SHOWN_MS + 150))
    })
  }

  it("is a labelled group of three named buttons and the figure, out of sight at rest", () => {
    const { group, calls } = zoomControl()
    expect(group().getAttribute("role")).toBe("group")
    expect(group().getAttribute("aria-label")).toBe("Zoom")
    expect(shown(group())).toBe("false")
    const buttons = [...group().querySelectorAll("button")]
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Zoom out (⌘−)",
      "Zoom in (⌘+)",
      "Show all checkpoints (⌘0)",
    ])
    for (const b of buttons)
      act(() => {
        b.click()
      })
    expect(calls.out).toHaveBeenCalledTimes(1)
    expect(calls.in).toHaveBeenCalledTimes(1)
    expect(calls.fit).toHaveBeenCalledTimes(1)
    expect(group().textContent).toBe("50%")
  })

  it("eases in when the pointer comes near the lower left, and out a moment after it leaves", async () => {
    const { group } = zoomControl()
    move(500, 300)
    expect(shown(group())).toBe("false")
    move(120, 600)
    expect(shown(group())).toBe("true")
    move(300, 300)
    expect(shown(group())).toBe("true")
    await rest()
    expect(shown(group())).toBe("false")
  })

  it("shows while the zoom changes, and folds away once it rests", async () => {
    const { group, render } = zoomControl(0.5)
    expect(shown(group())).toBe("false")
    render(0.62)
    expect(shown(group())).toBe("true")
    expect(group().textContent).toBe("62%")
    await rest()
    expect(shown(group())).toBe("false")
  })

  it("decides the zone from the window's lower left corner, and around the control where it stands higher", () => {
    const area = rect(0, 0, 720, 520)
    const control = rect(16, 400, 210, 434)
    expect(pointerNear({ x: 100, y: 500 }, control, area)).toBe(true)
    expect(pointerNear({ x: 159, y: 401 }, control, area)).toBe(true)
    expect(pointerNear({ x: 240, y: 420 }, control, area)).toBe(true)
    expect(pointerNear({ x: 400, y: 300 }, control, area)).toBe(false)
    expect(pointerNear({ x: 700, y: 500 }, control, area)).toBe(false)
  })
})

describe("a day's date", () => {
  const base = cp.layoutTimeline(list, 16 / 10)
  const day = base.days.find((d) => d.names.includes("b"))
  const cardsOf = (moves: Moves): ReadonlyMap<string, CardBox> =>
    cp.placeCards(base, moves).cards
  const three = [
    checkpoint("p", at(2026, 10, 25, 8)),
    checkpoint("q", at(2026, 10, 25, 9)),
    checkpoint("r", at(2026, 10, 25, 10)),
  ]

  it("sits where the layout puts it while the day's cards are where the layout put them", () => {
    for (const d of base.days) {
      const g = cp.dayGroup(d, base.cards)
      expect(g.label).toEqual(d.label)
      expect(g.rect).toEqual({
        x: d.x,
        y: d.y,
        width: d.width,
        height: d.height,
      })
    }
  })

  it("follows its cards: moved together it moves with them, at their top left, a little above", () => {
    if (day === undefined) throw new Error("no day")
    const by = { x: 300, y: -220 }
    const g = cp.dayGroup(day, cardsOf({ b: by, c: by }))
    expect(g.label.x).toBeCloseTo(day.label.x + by.x, 6)
    expect(g.label.y).toBeCloseTo(day.label.y + by.y, 6)
    expect(cp.dayGroup(day, cardsOf({ c: { x: 40, y: 0 } })).label).toEqual(
      day.label,
    )
  })

  it("stays with the rest of the day when one card is dragged out of it", () => {
    const layout = cp.layoutTimeline(three, 16 / 10)
    const d = layout.days[0]
    if (d === undefined) throw new Error("no day")
    const out = cp.placeCards(layout, { p: { x: -900, y: -700 } })
    const g = cp.dayGroup(d, out.cards)
    const q = out.cards.get("q")
    expect(g.label.x).toBeCloseTo(q?.x ?? 0, 6)
    expect(g.label.y).toBeCloseTo((q?.y ?? 0) - cp.LABEL_LIFT * d.scale, 6)
  })

  it("follows the day's earliest card when they are all apart", () => {
    const layout = cp.layoutTimeline(three, 16 / 10)
    const d = layout.days[0]
    if (d === undefined) throw new Error("no day")
    const apart = cp.placeCards(layout, {
      p: { x: 0, y: -900 },
      q: { x: 0, y: 0 },
      r: { x: 0, y: 900 },
    })
    const p = apart.cards.get("p")
    const g = cp.dayGroup(d, apart.cards)
    expect(g.label).toEqual({
      x: p?.x ?? 0,
      y: (p?.y ?? 0) - cp.LABEL_LIFT * d.scale,
    })
    expect(g.rect.width).toBe(p?.width ?? 0)
  })

  it("keeps the layout's place for a day none of whose cards are shown", () => {
    if (day === undefined) throw new Error("no day")
    expect(cp.dayGroup(day, new Map()).label).toEqual(day.label)
  })
})

describe("a card's note", () => {
  const cardNote = (
    text: string,
    tags: string[] = [],
  ): ReturnType<typeof cp.noteOf> =>
    cp.noteOf({ notes: { title: null, text, tags, updatedAt: "" } })

  it("is its text's first line, without markdown marks, and the whole text for the tooltip", () => {
    const n = cardNote(
      "\n## Signed in as **test@contoso.com**.\n\n- Excel activated",
      ["office"],
    )
    expect(n?.line).toBe("Signed in as test@contoso.com.")
    expect(n?.full).toBe(
      "## Signed in as **test@contoso.com**.\n\n- Excel activated\noffice",
    )
  })

  it("falls back to the manifest's note, then to the tags, and is nothing without any", () => {
    expect(cp.noteOf({ notes: null, note: "from the CLI" })?.line).toBe(
      "from the CLI",
    )
    expect(cardNote("", ["ci", "office"])?.line).toBe("ci, office")
    expect(cp.noteOf({ notes: null })).toBeNull()
    expect(cardNote("  ")).toBeNull()
    expect(
      cp.noteOf({
        notes: { title: "Only a title", text: "", tags: [], updatedAt: "" },
      }),
    ).toBeNull()
  })
})

describe("a card", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const NOW = new Date(2026, 10, 3, 15, 30).getTime()
  const box = {
    name: "x",
    x: 0,
    y: 0,
    width: 240,
    height: 150,
    frame: 150,
    scale: 1,
    day: 0,
    index: 0,
  }
  function card(c: Checkpoint, zoom = 1): HTMLElement {
    act(() => root?.unmount())
    document.body.replaceChildren()
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <CheckpointCard
          c={c}
          box={box}
          selected={false}
          zoom={zoom}
          now={NOW}
          dimmed={false}
          lit={false}
          carried={false}
          arriving={null}
          leaving={false}
          working={null}
          onSelect={() => undefined}
        />,
      ),
    )
    return host
  }
  const text = (host: HTMLElement, cls: string): string | undefined =>
    host.querySelector(`.${cls}`)?.textContent ?? undefined
  const taken = at(2026, 10, 21, 17, 38)
  const note = {
    title: null,
    text: "Signed in.\nMore.",
    tags: [],
    updatedAt: "",
  }
  const GIB = 1024 ** 3

  it("is one button holding the picture and its caption, so they are selected and carried as one", () => {
    const host = card(checkpoint("x", taken, { bytes: 7.8 * GIB }))
    const buttons = host.querySelectorAll("button")
    expect(buttons.length).toBe(1)
    expect(buttons[0]?.querySelector(".checkpoint__frame")).not.toBeNull()
    expect(buttons[0]?.querySelector(".checkpoint__caption")).not.toBeNull()
  })

  it("gives each fact its place: the name, the time, the kind with its glyph, the size, and no note when there is none", () => {
    const c = checkpoint("auto-1", taken, { kind: "auto", bytes: 7.8 * GIB })
    const host = card(c)
    expect(text(host, "checkpoint__name")).toBe("auto-1")
    expect(text(host, "checkpoint__when")).toMatch(/^Oct 21, 2026 at /)
    expect(text(host, "checkpoint__kind")).toBe("Saved while idle")
    expect(host.querySelector(".checkpoint__kind svg")).not.toBeNull()
    expect(text(host, "checkpoint__size")).toBe("7.8 GiB")
    expect(host.querySelector(".checkpoint__note")).toBeNull()
    expect(host.querySelector(".checkpoint__badge")).toBeNull()
    expect(
      host.querySelector(".checkpoint__frame .checkpoint__kind"),
    ).toBeNull()
  })

  it("shows a note as its own line: its notebook mark, its first line, the whole of it on hover", () => {
    const host = card(checkpoint("x", taken, { notes: note }))
    const line = host.querySelector(".checkpoint__note")
    expect(line?.textContent).toBe("Signed in.")
    expect(line?.getAttribute("title")).toBe("Signed in.\nMore.")
    expect(line?.querySelector("svg")).not.toBeNull()
    expect(
      host.querySelector(".checkpoint__facts")?.contains(line ?? null),
    ).toBe(false)
  })

  it("says every kind in the same words as the panel, with what made it as the chip's tooltip", () => {
    const words: Record<string, string> = {
      manual: "Taken by you",
      auto: "Saved while idle",
      baseline: "Fresh install",
      stow: "Saved on suspend",
      golden: "Test starting point",
    }
    for (const [kind, label] of Object.entries(words)) {
      const chip = card(checkpoint("x", taken, { kind })).querySelector(
        ".checkpoint__kind",
      )
      expect(chip?.textContent).toBe(label)
      expect(chip?.getAttribute("title")).toBe(kindTip(kind))
    }
  })

  it("states Can't restore on the picture, with the reason in its tooltip, not as a caption row", () => {
    const host = card(
      checkpoint("x", taken, { compatible: false, incompatible: ["display"] }),
    )
    const badge = host.querySelector(".checkpoint__badge")
    expect(badge?.closest(".checkpoint__frame")).not.toBeNull()
    expect(badge?.closest(".checkpoint__caption")).toBeNull()
    expect(badge?.textContent).toBe("Can't restore")
    expect(badge?.getAttribute("title")).toBe(
      "It was made with a different display setup, so it can't be restored on this machine.",
    )
    expect(host.querySelector(".checkpoint__size")?.getAttribute("title")).toBe(
      "Disk space on your Mac, at most: checkpoints share space",
    )
    expect(badge?.querySelectorAll("span").length).toBe(1)
  })

  it("names every fact in its one accessible name", () => {
    const c = checkpoint("x", taken, {
      kind: "stow",
      bytes: 7.8 * GIB,
      notes: note,
      compatible: false,
      incompatible: ["qemu"],
      title: "stow away",
    })
    const label = card(c).querySelector("button")?.getAttribute("aria-label")
    expect(label).toBe(cardLabel(c, NOW))
    expect(label).toContain("stow away")
    expect(label).toContain("Saved on suspend")
    expect(label).toContain("Oct 21, 2026 at")
    expect(label).toContain("7.8 GiB")
    expect(label).toContain("Has notes")
    expect(label).toContain("can't be restored on this machine")
    const plain = cardLabel(checkpoint("y", taken), NOW)
    expect(plain).not.toContain("Has notes")
    expect(plain).not.toContain("can't be restored")
  })

  it("thins its caption out with its width on screen: all, then the name alone, then the picture", () => {
    const c = checkpoint("x", taken, { notes: note })
    const parts = (zoom: number): string[] =>
      Array.from(
        card(c, zoom).querySelectorAll(".checkpoint__caption > span"),
      ).map((e) => e.className)
    expect(parts(FULL_WIDTH / 240)).toEqual([
      "checkpoint__name",
      "checkpoint__when",
      "checkpoint__facts",
      "checkpoint__note",
    ])
    expect(parts(NAME_WIDTH / 240)).toEqual(["checkpoint__name"])
    const picture = card(c, (NAME_WIDTH - 1) / 240)
    expect(picture.querySelector(".checkpoint__caption")).toBeNull()
    expect(picture.querySelector("button")?.getAttribute("title")).toContain(
      "x",
    )
  })

  it("uses an abstract wallpaper, not desktop chrome or placeholder copy, without a screenshot", () => {
    const host = card(checkpoint("no-picture", taken))
    const frame = host.querySelector(".checkpoint__frame")
    expect(frame?.getAttribute("data-empty")).toBe("true")
    expect(frame?.getAttribute("title")).toBe("No picture")
    expect(
      frame
        ?.querySelector(".checkpoint__wallpaper")
        ?.getAttribute("aria-hidden"),
    ).toBe("true")
    expect(frame?.querySelectorAll("linearGradient").length).toBe(3)
    expect(frame?.querySelector("text")).toBeNull()
    expect(frame?.querySelector("img")).toBeNull()
    expect(frame?.textContent).toBe("")
    const gradients = [
      ...(frame?.querySelectorAll("linearGradient") ?? []),
    ].map((el) => el.id)
    expect(new Set(gradients).size).toBe(3)
    expect(
      host.querySelector(".checkpoint__caption .checkpoint__name")?.textContent,
    ).toBe("no-picture")
  })

  it("marks a protected checkpoint with a lock, and says so to a screen reader", () => {
    const host = card(checkpoint("kept", taken, { protected: true }))
    expect(host.querySelector(".checkpoint__protected svg")).not.toBeNull()
    expect(
      host.querySelector(".checkpoint__hit")?.getAttribute("aria-label"),
    ).toContain(t("checkpoints.protected"))
    expect(
      card(checkpoint("plain", taken)).querySelector(".checkpoint__protected"),
    ).toBeNull()
  })

  it("has a glyph for each kind", () => {
    expect(
      new Set(["manual", "auto", "baseline", "stow", "golden"].map(kindIcon))
        .size,
    ).toBe(5)
  })
})

describe("New Checkpoint's name field", () => {
  let root: ReturnType<typeof createRoot> | null = null
  afterEach(() => {
    setSystemTime()
    act(() => root?.unmount())
    root = null
    document.body.replaceChildren()
  })
  const input = (): HTMLInputElement => {
    const field = document.querySelector<HTMLInputElement>(
      "#checkpoint-new-title",
    )
    if (field === null) throw new Error("no field")
    return field
  }
  const mount = (): ReturnType<typeof mock> => {
    const onSubmit = mock((..._: unknown[]) => undefined)
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <NewCheckpointForm
          live
          busy={false}
          onCancel={() => undefined}
          onSubmit={onSubmit}
        />,
      ),
    )
    return onSubmit
  }

  it("shows the date and time as its placeholder, with no explaining line", () => {
    const stamp = new Date(2026, 10, 3, 15, 30, 12)
    setSystemTime(stamp)
    mount()
    expect(input().placeholder).toBe(absoluteTime(stamp.getTime()))
    expect(input().placeholder).toMatch(/2026/)
    expect(document.body.textContent).not.toContain("Leave it empty")
    expect(document.querySelector(".checkpoints__hint")).toBeNull()
  })

  it("compresses a new checkpoint's memory unless asked not to, and explains the trade in its tooltip only", () => {
    const onSubmit = mock()
    const host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() =>
      root?.render(
        <NewCheckpointForm
          live
          busy={false}
          onCancel={() => undefined}
          onSubmit={onSubmit}
        />,
      ),
    )
    const box = document.querySelector<HTMLInputElement>(
      ".checkpoints__compression input",
    )
    expect(box?.checked).toBe(true)
    expect(
      document
        .querySelector(".checkpoints__compression")
        ?.getAttribute("title"),
    ).toBe(t("checkpoints.compressionHint"))
    const form = document.querySelector("form")
    act(() => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      )
    })
    expect(onSubmit.mock.calls[0]?.[2]).toBe("zstd")
    act(() => box?.click())
    act(() => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      )
    })
    expect(onSubmit.mock.calls[1]?.[2]).toBe("mapped")
  })

  it("spells the date out for today as for any day: what is stored never says Today", () => {
    expect(absoluteTime(new Date(2026, 10, 3, 15, 30).getTime(), "en-US")).toBe(
      "Nov 3, 2026 at 3:30 PM",
    )
  })

  it("keeps the placeholder current: it changes when the minute does", async () => {
    setSystemTime(new Date(2026, 10, 3, 15, 30, 59, 940))
    mount()
    const first = input().placeholder
    setSystemTime(new Date(2026, 10, 3, 15, 31, 0, 5))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400))
    })
    expect(input().placeholder).not.toBe(first)
    expect(input().placeholder).toBe(
      absoluteTime(new Date(2026, 10, 3, 15, 31).getTime()),
    )
  })

  it("hands over what was typed, and the placeholder's name for an empty field to be stored as", () => {
    const stamp = new Date(2026, 10, 3, 15, 30, 12)
    setSystemTime(stamp)
    const onSubmit = mount()
    act(() => {
      document
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        )
    })
    expect(onSubmit).toHaveBeenCalledWith(
      "",
      absoluteTime(stamp.getTime()),
      "zstd",
    )
  })
})
