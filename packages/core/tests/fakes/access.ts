import type { Deps } from "../../src/mcp"

export const ALLOW_ALL: Pick<Deps, "authorize" | "macAccess" | "policy"> = {
  authorize: () => ({ allowed: true }),
  macAccess: (_instance, path, op) => ({
    allowed: true,
    root: path,
    relative: "",
    op,
    from: "winvm",
    protectedByMacOS: false,
  }),
  policy: () => ({
    policy: { winvm: { mcp: "full", cua: "full", folders: [] }, instances: {} },
    error: null,
  }),
}
