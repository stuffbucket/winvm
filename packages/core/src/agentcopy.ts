import { win32 } from "node:path"

import type * as agent from "./agent"
import {
  folderOf,
  type GuestEntry,
  guestFolder,
  guestTree,
  type TreeCopyOptions,
  windowsNameProblem,
} from "./agentcmds"
import type { MacDecision, MacGrant, Op } from "./agentpolicy"
import { type MacEntry, macList, macMkdir, macRead, macWrite } from "./macfiles"

export type MacAccess = (path: string, op: Op) => MacDecision

export type CopyAgent = Pick<
  agent.AgentClient,
  "list" | "mkdir" | "put" | "download"
>

class CopyDenied extends Error {}

export interface Copied {
  readonly files: number
  readonly bytes: number
  readonly folder: boolean
}

const below = (path: string, relative: string): string =>
  relative === "" ? path : `${path}${path.endsWith("/") ? "" : "/"}${relative}`

function granted(access: MacAccess, path: string, op: Op): MacGrant {
  const d = access(path, op)
  if (!d.allowed) throw new CopyDenied(`Nothing was copied. ${d.reason}`)
  return d
}

async function transferFolder(g: MacGrant): Promise<void> {
  if (g.from === "built-in") await macMkdir({ ...g, relative: "" })
}

function checkWindowsNames(top: string, entries: readonly MacEntry[]): void {
  const children = new Map<string, string[]>()
  for (const e of entries) {
    if (e.relative === "") continue
    const cut = e.relative.lastIndexOf("/")
    const parent = cut < 0 ? "" : e.relative.slice(0, cut)
    const list = children.get(parent) ?? []
    list.push(e.relative.slice(cut + 1))
    children.set(parent, list)
  }
  for (const [parent, names] of children) {
    const problem = windowsNameProblem(below(top, parent), names)
    if (problem !== null) throw new CopyDenied(`Nothing was copied: ${problem}`)
  }
}

export async function copyToWindows(
  connect: () => Promise<CopyAgent>,
  access: MacAccess,
  mac: string,
  to: string,
  options: TreeCopyOptions = {},
): Promise<Copied> {
  const top = granted(access, mac, "read")
  await transferFolder(top)
  const entries = macList(top)
  const plan = entries.map((e) => ({
    e,
    g:
      e.relative === "" ? top : granted(access, below(mac, e.relative), "read"),
  }))
  checkWindowsNames(mac, entries)
  const c = await connect()
  let files = 0
  let bytes = 0
  for (const { e, g } of plan) {
    options.signal?.throwIfAborted()
    const dest =
      e.relative === "" ? to : win32.join(to, ...e.relative.split("/"))
    if (e.dir) {
      await guestFolder(c, dest)
      continue
    }
    bytes += (await c.put(dest, macRead(g))).bytes
    files += 1
    await options.onFile?.(files, bytes, below(mac, e.relative))
  }
  return { files, bytes, folder: entries[0]?.dir === true }
}

export async function copyFromWindows(
  c: CopyAgent,
  access: MacAccess,
  from: string,
  mac: string,
  options: TreeCopyOptions = {},
): Promise<Copied> {
  const top = granted(access, mac, "write")
  const listing = await folderOf(c, from)
  const tree: readonly GuestEntry[] =
    listing === null
      ? [{ guest: from, relative: [], dir: false }]
      : await guestTree(c, listing, options.signal)
  const plan = tree.map((e) => ({
    e,
    g:
      e.relative.length === 0
        ? top
        : granted(access, below(mac, e.relative.join("/")), "write"),
  }))
  await transferFolder(top)
  let files = 0
  let bytes = 0
  for (const { e, g } of plan) {
    options.signal?.throwIfAborted()
    if (e.dir) {
      await macMkdir(g)
      continue
    }
    const body = await c.download(e.guest)
    try {
      bytes += await macWrite(g, body)
    } finally {
      await body.cancel().catch(() => undefined)
    }
    files += 1
    await options.onFile?.(files, bytes, e.guest)
  }
  return { files, bytes, folder: listing !== null }
}
