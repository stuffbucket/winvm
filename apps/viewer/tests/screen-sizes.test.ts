import { describe, expect, it } from "bun:test"

import { clampSize, guestGeometryFor } from "@winvm/displayfit"

import {
  presetDisplaySize,
  SCREEN_PRESETS,
  screenPresetFromMenu,
  screenPresetId,
} from "../ui/src/features/screen/sizes"

describe("screen size presets", () => {
  it("are unique legal framebuffer sizes", () => {
    expect(new Set(SCREEN_PRESETS.map(screenPresetId)).size).toBe(
      SCREEN_PRESETS.length,
    )
    for (const preset of SCREEN_PRESETS) {
      expect(clampSize(preset)).toEqual({
        width: preset.width,
        height: preset.height,
      })
      expect(screenPresetFromMenu(screenPresetId(preset))).toEqual(preset)
    }
    expect(screenPresetFromMenu("view-screen-size-123x456")).toBeNull()
  })

  it("round-trips through display points at common monitor densities", () => {
    for (const preset of SCREEN_PRESETS) {
      for (const dpr of [1, 1.5, 2]) {
        expect(guestGeometryFor(presetDisplaySize(preset, dpr), dpr)).toEqual({
          width: preset.width,
          height: preset.height,
          scale: dpr * 100,
        })
      }
    }
  })
})
