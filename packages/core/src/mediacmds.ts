import { existsSync } from "node:fs"
import type { Args } from "./args"
import { finishManagedWindowsIso, managedWindowsIsoPaths } from "./media"

const print = (value: unknown): void => {
  console.log(JSON.stringify(value))
}

export function run(args: Args): number {
  const action = args.positional[0]
  if (action === "status") {
    const paths = managedWindowsIsoPaths()
    print({
      kind: "status",
      paths,
      ready: existsSync(paths.ready),
      partial: existsSync(paths.partial),
    })
    return 0
  }
  if (action === "finish") {
    const result = finishManagedWindowsIso()
    print(result)
    return result.kind === "ready" ? 0 : 1
  }

  console.error("::error::winvm media wants status or finish")
  return 1
}
