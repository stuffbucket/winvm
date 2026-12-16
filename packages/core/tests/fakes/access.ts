import type { Deps } from "../../src/mcp"

export const ALLOW_ALL: Pick<
  Deps,
  "authorize" | "macAccess" | "macFiles" | "notify" | "policy"
> = {
  authorize: () => ({ allowed: true }),
  macAccess: (_instance, path, op) => ({
    allowed: true,
    root: path,
    rule: path,
    relative: "",
    op,
    from: "winvm",
    protectedByMacOS: false,
    protectedFolders: [],
  }),
  macFiles: async () =>
    await Promise.reject(new Error("this test has no Mac file broker")),
  notify: async () => await Promise.resolve({ outcome: "shown", reason: null }),
  policy: () => ({
    policy: { winvm: { mcp: "full", cua: "full", folders: [] }, instances: {} },
    error: null,
  }),
}
