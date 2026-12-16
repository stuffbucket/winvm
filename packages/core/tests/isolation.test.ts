import { expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { basename, resolve } from "node:path"

const REACHES =
  /WINVM_FAKE_KEEPER|qemu\.launch\(|startKeeper\(|ensureWatcher\(|launchctl\(\)|"winvm\.ts"/

it("loads the fake launchctl and keeper first in every test that could reach launchd, wherever bun test starts", () => {
  const unguarded = readdirSync(import.meta.dir)
    .filter((n) => n.endsWith(".test.ts") && n !== basename(import.meta.path))
    .filter((n) => {
      const text = readFileSync(resolve(import.meta.dir, n), "utf8")
      return REACHES.test(text) && !text.startsWith('import "./preload"\n')
    })
  expect(unguarded).toEqual([])
})
