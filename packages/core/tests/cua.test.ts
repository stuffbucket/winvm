import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { inflateSync } from "node:zlib"
import type { Result, Rgb } from "../src/cua"
import {
  ACTIONS,
  ActionError,
  Computer,
  crop,
  DEFAULT_BOX,
  encodePng,
  fitScale,
  isAction,
  keysymToQcodes,
  modifiers,
  normalize,
  parseKeys,
  parsePpm,
  point,
  resize,
  scaled,
  toModel,
  toNative,
} from "../src/cua"
import {
  authorized,
  EXTRA_TOOLS,
  Extras,
  listen,
  parseSize,
  selectorFrom,
  systemPrompt,
} from "../src/cuacmds"
import { pngSize, scaleAxis } from "../src/input"
import * as ocr from "../src/ocr"
import type { Paths } from "../src/paths"
import type { Element, Ui } from "../src/ui"
import * as ui from "../src/ui"
import { FakeQmp } from "./fakes/qmp"

describe("scaling", () => {
  it("leaves a screen that fits alone", () => {
    expect(fitScale({ width: 800, height: 600 }, DEFAULT_BOX)).toBe(1)
    expect(fitScale({ width: 1280, height: 800 }, DEFAULT_BOX)).toBe(1)
    expect(scaled({ width: 800, height: 600 }, 1)).toEqual({
      width: 800,
      height: 600,
    })
  })

  it("shrinks 1920x1080 into 1280x800 by width, aspect kept", () => {
    const s = fitScale({ width: 1920, height: 1080 }, DEFAULT_BOX)
    expect(s).toBeCloseTo(2 / 3, 10)
    expect(scaled({ width: 1920, height: 1080 }, s)).toEqual({
      width: 1280,
      height: 720,
    })
  })

  it("shrinks a tall screen by height", () => {
    const s = fitScale({ width: 1600, height: 1200 }, DEFAULT_BOX)
    expect(scaled({ width: 1600, height: 1200 }, s)).toEqual({
      width: 1067,
      height: 800,
    })
  })

  it("maps model coordinates back to framebuffer pixels", () => {
    const native = { width: 1920, height: 1080 }
    const s = 2 / 3
    expect(toNative(640, 360, s, native)).toEqual({ x: 960, y: 540 })
    expect(toNative(0, 0, s, native)).toEqual({ x: 0, y: 0 })
    expect(toNative(1279, 719, s, native)).toEqual({ x: 1919, y: 1079 })
    expect(toModel(960, 540, s)).toEqual({ x: 640, y: 360 })
  })

  it("takes the edge pixel, or one past it, as the edge", () => {
    const native = { width: 1920, height: 1080 }
    const s = 2 / 3
    expect(toNative(1280, 720, s, native)).toEqual({ x: 1919, y: 1079 })
    expect(toNative(1279.8, 719.8, s, native)).toEqual({ x: 1919, y: 1079 })
    expect(toNative(1280.4, 0, s, native)).toEqual({ x: 1919, y: 0 })
    expect(toNative(-0.4, -0.5, s, native)).toEqual({ x: 0, y: 0 })
    expect(toNative(800, 600, 1, { width: 800, height: 600 })).toEqual({
      x: 799,
      y: 599,
    })
  })

  it("refuses a point off the screenshot, giving the valid range", () => {
    const native = { width: 1920, height: 1080 }
    const s = 2 / 3
    const off = (x: number, y: number): string => {
      try {
        toNative(x, y, s, native)
      } catch (error) {
        expect(error).toBeInstanceOf(ActionError)
        return (error as Error).message
      }
      throw new Error(`${String(x)},${String(y)} was accepted`)
    }
    expect(off(2000, 50)).toBe(
      "2000,50 is off the 1280x720 screenshot: x must be 0 to 1279 and y 0 to 719, in the latest screenshot's pixels. Screenshots show the 1920x1080 screen at 67%, so don't use the screen's own pixels or a zoomed image's. Nothing was sent.",
    )
    off(1280.5, 0)
    off(0, 721)
    off(-0.6, 0)
    off(5000, -3)
    expect(() => toNative(801, 0, 1, { width: 800, height: 600 })).toThrow(
      "x must be 0 to 799 and y 0 to 599, in the latest screenshot's pixels. Don't use a zoomed image's pixels.",
    )
  })

  it("round-trips every model pixel to within one framebuffer pixel", () => {
    const native = { width: 1920, height: 1080 }
    const s = fitScale(native, DEFAULT_BOX)
    for (const x of [0, 1, 2, 100, 641, 1279]) {
      const n = toNative(x, 0, s, native)
      expect(Math.abs(toModel(n.x, 0, s).x - x)).toBeLessThanOrEqual(1)
    }
  })
})

describe("keys", () => {
  it("maps xdotool names, case-insensitively", () => {
    expect(parseKeys("Return")).toEqual({ qcodes: ["ret"], unknown: null })
    expect(parseKeys("ctrl+s")).toEqual({
      qcodes: ["ctrl", "s"],
      unknown: null,
    })
    expect(parseKeys("alt+Tab")).toEqual({
      qcodes: ["alt", "tab"],
      unknown: null,
    })
    expect(parseKeys("super")).toEqual({ qcodes: ["meta_l"], unknown: null })
    expect(parseKeys("super+r")).toEqual({
      qcodes: ["meta_l", "r"],
      unknown: null,
    })
    expect(parseKeys("ctrl+shift+Escape")).toEqual({
      qcodes: ["ctrl", "shift", "esc"],
      unknown: null,
    })
    expect(parseKeys("Page_Down").qcodes).toEqual(["pgdn"])
    expect(parseKeys("Prior").qcodes).toEqual(["pgup"])
    expect(parseKeys("Next").qcodes).toEqual(["pgdn"])
    expect(parseKeys("BackSpace").qcodes).toEqual(["backspace"])
    expect(parseKeys("KP_Enter").qcodes).toEqual(["kp_enter"])
    expect(parseKeys("KP_7").qcodes).toEqual(["kp_7"])
    expect(parseKeys("F5").qcodes).toEqual(["f5"])
    expect(parseKeys("F12").qcodes).toEqual(["f12"])
    expect(parseKeys("ctrl+alt+Delete").qcodes).toEqual([
      "ctrl",
      "alt",
      "delete",
    ])
    expect(parseKeys("XF86AudioMute").qcodes).toEqual(["audiomute"])
  })

  it("takes a letter's key whatever its case, as xdotool does", () => {
    expect(parseKeys("ctrl+S").qcodes).toEqual(["ctrl", "s"])
    expect(parseKeys("a").qcodes).toEqual(["a"])
  })

  it("brings shift for shifted punctuation", () => {
    expect(keysymToQcodes("plus")).toEqual(["shift", "equal"])
    expect(keysymToQcodes("exclam")).toEqual(["shift", "1"])
    expect(keysymToQcodes("question")).toEqual(["shift", "slash"])
    expect(keysymToQcodes("ISO_Left_Tab")).toEqual(["shift", "tab"])
    expect(parseKeys("ctrl+plus").qcodes).toEqual(["ctrl", "shift", "equal"])
    expect(parseKeys("ctrl+shift+plus").qcodes).toEqual([
      "ctrl",
      "shift",
      "equal",
    ])
    expect(parseKeys("period").qcodes).toEqual(["dot"])
    expect(parseKeys("/").qcodes).toEqual(["slash"])
  })

  it("keeps a literal + as a key", () => {
    expect(parseKeys("+").qcodes).toEqual(["shift", "equal"])
    expect(parseKeys("ctrl++").qcodes).toEqual(["ctrl", "shift", "equal"])
  })

  it("names what it can't map", () => {
    expect(parseKeys("ctrl+Hyperdrive")).toEqual({
      qcodes: [],
      unknown: "Hyperdrive",
    })
    expect(parseKeys("é").unknown).toBe("é")
    expect(parseKeys("").unknown).toBe("")
  })

  it("reads click/scroll modifiers from text", () => {
    expect(modifiers({})).toEqual([])
    expect(modifiers({ text: "shift" })).toEqual(["shift"])
    expect(modifiers({ text: "ctrl+shift" })).toEqual(["ctrl", "shift"])
    expect(modifiers({ text: "super" })).toEqual(["meta_l"])
    expect(() => modifiers({ text: "shift+nope" })).toThrow(
      'unknown modifier key "nope"',
    )
  })
})

describe("requests", () => {
  it("normalizes both shapes", () => {
    expect(normalize({ action: "left_click", coordinate: [1, 2] })).toEqual({
      action: "left_click",
      params: { coordinate: [1, 2] },
    })
    expect(normalize("left_click", { coordinate: [1, 2] })).toEqual({
      action: "left_click",
      params: { coordinate: [1, 2] },
    })
    expect(normalize({ coordinate: [1, 2] }).action).toBe("")
  })

  it("knows the toolset's 17 members", () => {
    expect(ACTIONS.length).toBe(17)
    expect(isAction("zoom")).toBe(true)
    expect(isAction("teleport")).toBe(false)
  })

  it("validates points", () => {
    expect(point({ coordinate: [3, 4] }, "coordinate")).toEqual({ x: 3, y: 4 })
    expect(() => point({ coordinate: [3] }, "coordinate")).toThrow(
      "coordinate must be [x, y]",
    )
    expect(() => point({ coordinate: ["3", 4] }, "coordinate")).toThrow()
    expect(() => point({}, "start_coordinate")).toThrow(
      "start_coordinate must be [x, y]",
    )
  })
})

const solid = (
  width: number,
  height: number,
  rgb: readonly [number, number, number],
): Rgb => {
  const data = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i += 1) data.set(rgb, i * 3)
  return { width, height, data }
}

describe("images", () => {
  it("decodes QEMU's PPM", () => {
    const body = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9])
    const img = parsePpm(Buffer.concat([Buffer.from("P6\n2 2\n255\n"), body]))
    expect(img.width).toBe(2)
    expect(img.height).toBe(2)
    expect([...img.data]).toEqual([...body])
    expect(() => parsePpm(Buffer.from("P6\n2 2\n255\n\x00"))).toThrow(
      "truncated",
    )
    expect(() => parsePpm(Buffer.from("P3\n2 2\n255\n"))).toThrow()
  })

  it("area-averages when shrinking", () => {
    const img: Rgb = {
      width: 2,
      height: 1,
      data: new Uint8Array([0, 0, 0, 255, 255, 255]),
    }
    expect([...resize(img, 1, 1).data]).toEqual([128, 128, 128])
    const big = resize(solid(1920, 1080, [10, 20, 30]), 1280, 720)
    expect(big.width).toBe(1280)
    expect(big.data.length).toBe(1280 * 720 * 3)
    expect([...big.data.subarray(0, 3)]).toEqual([10, 20, 30])
    expect([...big.data.subarray(big.data.length - 3)]).toEqual([10, 20, 30])
  })

  it("grows smoothly (zoom)", () => {
    const img: Rgb = {
      width: 2,
      height: 1,
      data: new Uint8Array([0, 0, 0, 200, 200, 200]),
    }
    const out = resize(img, 4, 1)
    expect(out.data[0]).toBe(0)
    expect(out.data[9]).toBe(200)
    expect(out.data[3]).toBeGreaterThan(0)
    expect(out.data[3]).toBeLessThan(200)
  })

  it("crops, clamped to the image", () => {
    const img: Rgb = {
      width: 3,
      height: 2,
      data: new Uint8Array([
        1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6,
      ]),
    }
    const c = crop(img, 1, 1, 3, 2)
    expect(c.width).toBe(2)
    expect(c.height).toBe(1)
    expect([...c.data]).toEqual([5, 5, 5, 6, 6, 6])
    const d = crop(img, -5, -5, 99, 99)
    expect([d.width, d.height]).toEqual([3, 2])
    const e = crop(img, 2, 1, 2, 1)
    expect([e.width, e.height]).toEqual([1, 1])
  })

  it("encodes a valid PNG that decodes back to its pixels", () => {
    const img: Rgb = {
      width: 3,
      height: 2,
      data: new Uint8Array([
        1, 2, 3, 250, 0, 7, 9, 9, 9, 0, 0, 0, 255, 255, 255, 40, 50, 60,
      ]),
    }
    const png = encodePng(img)
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
    expect(pngSize(png)).toEqual({ width: 3, height: 2 })
    const idatAt = png.indexOf("IDAT")
    const len = png.readUInt32BE(idatAt - 4)
    const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len))
    const out: number[] = []
    for (let y = 0; y < 2; y += 1) {
      const row = raw.subarray(y * 10, y * 10 + 10)
      expect(row[0]).toBe(1)
      const px: number[] = []
      for (let i = 0; i < 9; i += 1)
        px.push(((row[i + 1] ?? 0) + (i >= 3 ? (px[i - 3] ?? 0) : 0)) & 0xff)
      out.push(...px)
    }
    expect(out).toEqual([...img.data])
  })
})

describe("serve and run helpers", () => {
  it("parses --size", () => {
    expect(parseSize(undefined)).toEqual(DEFAULT_BOX)
    expect(parseSize("1366x768")).toEqual({ width: 1366, height: 768 })
    expect(parseSize("1366X768")).toEqual({ width: 1366, height: 768 })
    expect(parseSize("4000x3000")).toBeNull()
    expect(parseSize("big")).toBeNull()
  })

  it("checks the bearer token", () => {
    expect(authorized("Bearer s3cret", "s3cret")).toBe(true)
    expect(authorized("Bearer s3cre", "s3cret")).toBe(false)
    expect(authorized("Bearer s3cretx", "s3cret")).toBe(false)
    expect(authorized("s3cret", "s3cret")).toBe(false)
    expect(authorized(null, "s3cret")).toBe(false)
  })

  it("takes only known selector keys from tool input", () => {
    expect(
      selectorFrom({
        name: "OK",
        controlType: "Button",
        hwnd: 5,
        window: "",
        extra: "x",
      }),
    ).toEqual({ name: "OK", controlType: "Button" })
  })

  it("declares well-formed extra tools", () => {
    expect(EXTRA_TOOLS.map((t) => t.name)).toEqual([
      "ui_find",
      "ui_click",
      "ocr_find",
    ])
    for (const t of EXTRA_TOOLS) expect(t.input_schema.type).toBe("object")
  })

  it("tells the model the screenshot size", () => {
    expect(systemPrompt({ width: 1280, height: 720 }, false)).toContain(
      "1280x720",
    )
    expect(systemPrompt({ width: 1280, height: 720 }, false)).not.toContain(
      "ui_find",
    )
    expect(systemPrompt({ width: 1280, height: 720 }, true)).toContain(
      "ui_find",
    )
  })
})

describe("cua serve's listener", () => {
  it("keeps a request open while a long action runs", async () => {
    const real = Bun.serve.bind(Bun) as (
      o: object,
    ) => ReturnType<typeof Bun.serve>
    const spy = spyOn(Bun, "serve").mockImplementation((o: object) =>
      real({ idleTimeout: 1, ...o }),
    )
    const slow = async (): Promise<Response> => {
      await Bun.sleep(5500)
      return new Response("done")
    }
    const ours = listen(0, slow)
    const unset = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: slow })
    try {
      const get = async (port: number | undefined): Promise<string> =>
        await fetch(`http://127.0.0.1:${String(port)}/`).then(
          async (r) => await r.text(),
          (e: unknown) => `dropped: ${String(e)}`,
        )
      const [mine, control] = await Promise.all([
        get(ours.port),
        get(unset.port),
      ])
      expect(control).toStartWith("dropped")
      expect(mine).toBe("done")
    } finally {
      spy.mockRestore()
      await ours.stop(true)
      await unset.stop(true)
    }
  }, 20_000)
})

describe("extra tools after the screen resizes", () => {
  const BOX = { width: 640, height: 400 }
  const TARGET = [600, 180, 40, 40] as const
  let dir = ""
  let qmp: FakeQmp
  let screen = { width: 1280, height: 800 }
  const sent: { type: string; data: { axis?: string; value?: number } }[] = []
  let computer: Computer

  beforeEach(async () => {
    dir = mkdtempSync(resolve(tmpdir(), "winvm-cua-extras-"))
    qmp = new FakeQmp(resolve(dir, "qmp.sock"))
    screen = { width: 1280, height: 800 }
    sent.length = 0
    qmp.handler = (cmd) => {
      const args = (cmd.arguments ?? {}) as Record<string, unknown>
      if (cmd.execute === "screendump") {
        const { width: w, height: h } = screen
        writeFileSync(
          String(args.filename),
          Buffer.concat([
            Buffer.from(`P6\n${String(w)} ${String(h)}\n255\n`, "latin1"),
            Buffer.alloc(w * h * 3, 0x80),
          ]),
        )
      }
      if (cmd.execute === "input-send-event")
        sent.push(...(args.events as typeof sent))
      return { return: {} }
    }
    await qmp.listen()
    computer = new Computer({ qmp: qmp.path } as Paths, BOX)
    expect((await computer.run("screenshot", {})).isError).toBe(false)
    expect((await computer.display()).scale).toBe(0.5)
    screen = { width: 640, height: 400 }
  })

  afterEach(async () => {
    computer.close()
    await qmp.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const said = (r: Result): string =>
    r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")

  const clicksTheTarget = async (reply: string): Promise<void> => {
    const m = /centre \[(\d+), (\d+)\]/.exec(reply)
    expect(m?.slice(1)).toEqual(["620", "200"])
    sent.length = 0
    const r = await computer.run("left_click", {
      coordinate: [Number(m?.[1]), Number(m?.[2])],
    })
    expect(r.isError).toBe(false)
    expect(sent.find((e) => e.data.axis === "x")?.data.value).toBe(
      scaleAxis(620, 640),
    )
    expect(sent.find((e) => e.data.axis === "y")?.data.value).toBe(
      scaleAxis(200, 400),
    )
  }

  it("scales ocr_find by the screen OCR read, and clicks agree", async () => {
    const find = spyOn(ocr, "findOnScreen").mockImplementation(async () => {
      const box: ocr.TextBox = { text: "OK", confidence: 0.9, box: TARGET }
      const last = { boxes: [box], ...screen, shotMs: 0, ocrMs: 0 }
      return await Promise.resolve({ hit: box, last })
    })
    try {
      const extras = new Extras("cua-test", computer)
      const r = await extras.run("ocr_find", { text: "OK" })
      expect(r.isError).toBe(false)
      expect(said(r)).toContain(
        "changed size to 640x400; screenshots are now 640x400",
      )
      await clicksTheTarget(said(r))
      expect(said(await extras.run("ocr_find", { text: "OK" }))).not.toContain(
        "changed size",
      )
    } finally {
      find.mockRestore()
    }
  })

  it("scales ui_find and ui_click by the current screen, and clicks agree", async () => {
    const button: Element = {
      name: "OK",
      controlType: "Button",
      bounds: TARGET,
      pid: 1,
    }
    const fake = {
      findAll: async () => await Promise.resolve([button]),
      click: async () =>
        await Promise.resolve({ did: "click", element: button, ms: 0 }),
    } as unknown as Ui
    const open = spyOn(ui, "forInstance").mockResolvedValue(fake)
    try {
      const extras = new Extras("cua-test", computer)
      const found = await extras.run("ui_find", { name: "OK" })
      expect(found.isError).toBe(false)
      expect(said(found)).toContain("box [600, 180, 40x40]")
      expect(said(found)).toContain("changed size to 640x400")
      await clicksTheTarget(said(found))

      screen = { width: 1280, height: 800 }
      const clicked = await extras.run("ui_click", { name: "OK" })
      expect(said(clicked)).toContain("centre [310, 100]")
      expect(said(clicked)).toContain("changed size to 1280x800")
      expect((await computer.display()).scale).toBe(0.5)
    } finally {
      open.mockRestore()
    }
  })

  it("refuses a point off the screen a fresh look found, not the old one", async () => {
    screen = { width: 320, height: 200 }
    const find = spyOn(ocr, "findOnScreen").mockImplementation(async () => {
      const last = { boxes: [], ...screen, shotMs: 0, ocrMs: 0 }
      return await Promise.resolve({ hit: null, last })
    })
    try {
      await new Extras("cua-test", computer).run("ocr_find", { text: "OK" })
      sent.length = 0
      const r = await computer.run("left_click", { coordinate: [400, 100] })
      expect(r.isError).toBe(true)
      expect(said(r)).toContain("off the 320x200 screenshot")
      expect(sent).toEqual([])
    } finally {
      find.mockRestore()
    }
  })
})
