import { Switch as BaseSwitch } from "@base-ui/react/switch"
import type { JSX } from "react"

import { useRowLabel } from "./SettingsLayout"

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
}: {
  readonly checked: boolean
  readonly onCheckedChange: (next: boolean) => void
  readonly disabled?: boolean
  readonly label?: string
}): JSX.Element {
  return (
    <BaseSwitch.Root
      className="switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => {
        onCheckedChange(next)
      }}
      {...useRowLabel(label)}
    >
      <BaseSwitch.Thumb className="switch__thumb" />
    </BaseSwitch.Root>
  )
}
