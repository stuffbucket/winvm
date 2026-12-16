import { randomBytes } from "node:crypto"
import { constants, lstatSync, readdirSync, realpathSync } from "node:fs"
import { mkdir, open, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

import type { MacGrant } from "./agentpolicy"

export class MacFileError extends Error {}

export interface MacEntry {
  readonly relative: string
  readonly dir: boolean
}

const MAX_DEPTH = 64
const MAX_ENTRIES = 100_000

const pathOf = (g: MacGrant): string =>
  g.relative === "" ? g.root : join(g.root, g.relative)

const fold = (p: string): string => p.normalize("NFC").toLowerCase()

function existing(path: string): string {
  for (let p = path; ; p = dirname(p)) {
    try {
      lstatSync(p)
      return p
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      if (dirname(p) === p) return p
    }
  }
}

function direct(path: string): void {
  const have = existing(path)
  if (fold(realpathSync.native(have)) !== fold(have))
    throw new MacFileError(`${path} is reached through a symbolic link`)
}

function entry(path: string): "file" | "dir" {
  const st = lstatSync(path)
  if (st.isSymbolicLink())
    throw new MacFileError(`${path} is a symbolic link; links aren't copied`)
  if (st.isDirectory()) return "dir"
  if (!st.isFile())
    throw new MacFileError(`${path} isn't a regular file or folder`)
  if (st.nlink > 1)
    throw new MacFileError(`${path} has other hard links; it isn't copied`)
  return "file"
}

export function macList(g: MacGrant): readonly MacEntry[] {
  const top = pathOf(g)
  try {
    lstatSync(top)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new MacFileError(`${top} doesn't exist on the Mac`)
    throw error
  }
  direct(top)
  const out: MacEntry[] = []
  const walk = (relative: string, depth: number): void => {
    if (depth > MAX_DEPTH)
      throw new MacFileError(
        `${top} is deeper than ${String(MAX_DEPTH)} folders`,
      )
    const path = relative === "" ? top : join(top, relative)
    const kind = entry(path)
    out.push({ relative, dir: kind === "dir" })
    if (out.length > MAX_ENTRIES)
      throw new MacFileError(
        `${top} holds more than ${String(MAX_ENTRIES)} entries`,
      )
    if (kind === "dir")
      for (const name of readdirSync(path).sort())
        walk(relative === "" ? name : join(relative, name), depth + 1)
  }
  walk("", 0)
  return out
}

export function macRead(g: MacGrant): Blob {
  const path = pathOf(g)
  direct(path)
  if (entry(path) !== "file") throw new MacFileError(`${path} is a folder`)
  return Bun.file(path)
}

export async function macMkdir(g: MacGrant): Promise<void> {
  const path = pathOf(g)
  direct(path)
  await mkdir(path, { recursive: true })
  direct(path)
}

export async function macWrite(
  g: MacGrant,
  body: ReadableStream<Uint8Array>,
): Promise<number> {
  const path = pathOf(g)
  const parent = dirname(path)
  direct(path)
  await mkdir(parent, { recursive: true })
  direct(path)
  const temp = join(parent, `.winvm-${randomBytes(12).toString("hex")}.part`)
  const file = await open(
    temp,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o644,
  )
  let n = 0
  try {
    try {
      for await (const chunk of body) {
        n += chunk.length
        await file.write(chunk)
      }
    } finally {
      await file.close()
    }
    await rename(temp, path)
    return n
  } finally {
    await rm(temp, { force: true })
  }
}
