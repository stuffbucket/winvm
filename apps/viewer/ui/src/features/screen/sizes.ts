import type { Size } from "@winvm/displayfit"

import sizes from "../../../../screen-sizes.json"

export interface ScreenPreset extends Size {
  readonly label: string
}

export const SCREEN_PRESETS: readonly ScreenPreset[] = sizes

export const screenPresetId = (preset: Size): string =>
  `view-screen-size-${String(preset.width)}x${String(preset.height)}`

export const screenPresetFromMenu = (id: string): ScreenPreset | null =>
  SCREEN_PRESETS.find((preset) => screenPresetId(preset) === id) ?? null

export function presetDisplaySize(preset: Size, dpr: number): Size {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  return { width: preset.width / ratio, height: preset.height / ratio }
}
