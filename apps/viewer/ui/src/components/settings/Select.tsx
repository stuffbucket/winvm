import { Select as BaseSelect } from "@base-ui/react/select"
import { createContext, type JSX, useContext } from "react"

import { px, spacing } from "../../styles/theme"
import { Icon } from "../Icon"
import type { Choice } from "./Segmented"
import { useRowLabel } from "./SettingsLayout"

export const PopupHost = createContext<HTMLElement | null>(null)

export function Select({
  value,
  choices,
  onValueChange,
  disabled,
  label,
  prefix,
}: {
  readonly value: string
  readonly choices: readonly Choice[]
  readonly onValueChange: (next: string) => void
  readonly disabled?: boolean
  readonly label?: string
  readonly prefix?: string
}): JSX.Element {
  const host = useContext(PopupHost)
  const named = useRowLabel(label)
  return (
    <BaseSelect.Root
      value={value}
      items={choices.map((c) => ({ value: c.value, label: c.label }))}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string" && next !== value) onValueChange(next)
      }}
    >
      <BaseSelect.Trigger className="select" {...named}>
        {prefix !== undefined && (
          <span className="select__prefix">{prefix}</span>
        )}
        <BaseSelect.Value className="select__value" />
        <BaseSelect.Icon className="select__icon">
          <Icon name="chevronDown" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={host}>
        <BaseSelect.Positioner
          className="menu-positioner"
          alignItemWithTrigger={false}
          sideOffset={px(spacing[1])}
        >
          <BaseSelect.Popup className="menu">
            {choices.map((c) => (
              <BaseSelect.Item
                key={c.value}
                value={c.value}
                className="menu-item select-item"
              >
                <BaseSelect.ItemIndicator
                  className="menu-item__check"
                  keepMounted
                >
                  <Icon name="check" />
                </BaseSelect.ItemIndicator>
                <BaseSelect.ItemText className="menu-item__label">
                  {c.label}
                </BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  )
}
