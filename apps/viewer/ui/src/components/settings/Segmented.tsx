import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { type JSX, useEffect, useRef } from "react"

import { useRowLabel } from "./SettingsLayout"

export interface Choice {
  readonly value: string
  readonly label: string
  readonly title?: string | undefined
}

function Items({
  choices,
}: {
  readonly choices: readonly Choice[]
}): JSX.Element {
  return (
    <>
      {choices.map((c) => (
        <Toggle
          key={c.value}
          value={c.value}
          className="segmented__item"
          title={c.title}
        >
          {c.label}
        </Toggle>
      ))}
    </>
  )
}

export function Segmented({
  value,
  choices,
  onValueChange,
  disabled,
  label,
}: {
  readonly value: string
  readonly choices: readonly Choice[]
  readonly onValueChange: (next: string) => void
  readonly disabled?: boolean
  readonly label?: string
}): JSX.Element {
  const group = useRef<HTMLDivElement | null>(null)
  const shown = useRef(value)
  useEffect(() => {
    if (shown.current === value) return
    shown.current = value
    const g = group.current
    if (g === null || !g.contains(document.activeElement)) return
    g.querySelector<HTMLElement>("[data-pressed]")?.focus()
  }, [value])
  return (
    <ToggleGroup
      ref={group}
      className="segmented"
      value={[value]}
      disabled={disabled}
      onValueChange={(next) => {
        const picked = next.find((v) => v !== value)
        if (picked !== undefined) onValueChange(picked)
      }}
      {...useRowLabel(label)}
    >
      <Items choices={choices} />
    </ToggleGroup>
  )
}

export function Toggles({
  values,
  choices,
  onValuesChange,
  disabled,
  label,
}: {
  readonly values: readonly string[]
  readonly choices: readonly Choice[]
  readonly onValuesChange: (next: readonly string[]) => void
  readonly disabled?: boolean
  readonly label?: string
}): JSX.Element {
  return (
    <ToggleGroup
      className="segmented"
      multiple
      value={values}
      disabled={disabled}
      onValueChange={(next) => {
        onValuesChange(
          choices.map((c) => c.value).filter((v) => next.includes(v)),
        )
      }}
      {...useRowLabel(label)}
    >
      <Items choices={choices} />
    </ToggleGroup>
  )
}
