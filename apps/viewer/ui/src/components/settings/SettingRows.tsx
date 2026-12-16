import { type JSX, type ReactNode, useEffect, useRef, useState } from "react"

import { t } from "../../i18n"
import { NumberField } from "../NumberField"
import { SettingsRow } from "./SettingsLayout"
import { Switch } from "./Switch"
import { useSave } from "./save"

interface RowText {
  readonly label: string
  readonly hint?: ReactNode
  readonly disabled?: boolean
}

export function SwitchRow({
  label,
  hint,
  disabled = false,
  value,
  write,
}: RowText & {
  readonly value: boolean | null
  readonly write: (next: boolean) => Promise<void>
}): JSX.Element {
  const save = useSave()
  const [pending, setPending] = useState<boolean | null>(null)
  const shown = pending ?? value
  return (
    <SettingsRow
      label={label}
      hint={hint}
      disabled={disabled}
      status={save.state}
      control={
        <Switch
          checked={shown === true}
          disabled={disabled || shown === null}
          onCheckedChange={(next) => {
            void save.run(async () => {
              setPending(next)
              try {
                await write(next)
              } finally {
                setPending(null)
              }
            }, t("settings.failed"))
          }}
        />
      }
    />
  )
}

export function NumberRow({
  label,
  hint,
  disabled = false,
  value,
  min,
  max,
  step = 1,
  unit,
  inputLabel = label,
  write,
}: RowText & {
  readonly value: number | null
  readonly min: number
  readonly max?: number
  readonly step?: number
  readonly unit?: string
  readonly inputLabel?: string
  readonly write: (next: number) => Promise<void>
}): JSX.Element {
  const save = useSave()
  const [draft, setDraft] = useState<number | null>(null)
  const stored = useRef(value)
  stored.current = value
  const latest = useRef<number | null>(null)
  const flushing = useRef(false)
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  const flush = async (): Promise<void> => {
    flushing.current = true
    let saved: number | null = null
    while (latest.current !== null) {
      const next = latest.current
      latest.current = null
      if (next === stored.current || next === saved) continue
      if (await save.run(() => write(next), t("settings.failed"))) saved = next
    }
    flushing.current = false
    if (alive.current) setDraft(null)
  }
  return (
    <SettingsRow
      label={label}
      hint={hint}
      disabled={disabled}
      status={save.state}
      control={
        value !== null && (
          <NumberField
            value={draft ?? value}
            min={min}
            max={max}
            step={step}
            unit={unit}
            disabled={disabled}
            label={inputLabel}
            decrementLabel={t("settings.decrease", { what: label })}
            incrementLabel={t("settings.increase", { what: label })}
            onValueChange={setDraft}
            onValueCommitted={(next) => {
              setDraft(next)
              latest.current = next
              if (!flushing.current) void flush()
            }}
          />
        )
      }
    />
  )
}
