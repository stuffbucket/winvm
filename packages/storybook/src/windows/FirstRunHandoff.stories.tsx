import type { Meta, StoryObj } from "@storybook/react-vite"
import type { CSSProperties } from "react"
import type { WindowsSetupState } from "../../../../apps/viewer/ui/src/features/media/state"
import { WindowsMediaSetup } from "../../../../apps/viewer/ui/src/features/media/WindowsMediaSetup"

const frame = {
  width: "100vw",
  height: "100vh",
  "--display-ratio": "1.6",
} as CSSProperties

const noop = (): void => undefined

const Handoff = ({ state }: { readonly state: WindowsSetupState }) => (
  <div className="display display--fill" style={frame}>
    <WindowsMediaSetup
      state={state}
      onDownload={noop}
      onChoose={noop}
      onBuild={noop}
      onStart={noop}
      onDisplayRetry={noop}
      onOpenMicrosoft={noop}
    />
  </div>
)

const meta = {
  title: "Windows/First run handoff",
  component: Handoff,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Handoff>

export default meta

type Story = StoryObj<typeof meta>

export const OpeningDesktop: Story = {
  args: { state: { kind: "starting", step: "display" } },
}

export const DisplayDidNotAppear: Story = {
  args: { state: { kind: "failed", at: "display" } },
}
