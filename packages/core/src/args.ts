export interface Args {
  readonly flags: ReadonlyMap<string, string>
  readonly positional: readonly string[]
  readonly rest: readonly string[]
}

export function parseArgs(argv: readonly string[]): Args {
  const flags = new Map<string, string>()
  const positional: string[] = []
  const rest: string[] = []
  let afterDoubleDash = false

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === undefined) continue
    if (afterDoubleDash) {
      rest.push(a)
      continue
    }
    if (a === "--") {
      afterDoubleDash = true
      continue
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      if (eq > 2) {
        flags.set(a.slice(2, eq), a.slice(eq + 1))
        continue
      }
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && (next === "-" || !next.startsWith("-"))) {
        flags.set(key, next)
        i += 1
      } else {
        flags.set(key, "true")
      }
      continue
    }
    if (a === "-i") {
      const next = argv[i + 1]
      if (next !== undefined) {
        flags.set("instance", next)
        i += 1
      }
      continue
    }
    positional.push(a)
  }
  return { flags, positional, rest }
}

export type CliObject = "save" | "snapshot"

const OBJECTS: ReadonlyMap<string, readonly CliObject[]> = new Map([
  ["list", ["save", "snapshot"]],
  ["delete", ["save"]],
  ["protect", ["save"]],
  ["unprotect", ["save"]],
  ["show", ["save"]],
  ["edit", ["save"]],
])

export function objectOf(
  verb: string | undefined,
  word: string | undefined,
): CliObject | null | { readonly error: string } {
  if (verb === undefined) return null
  const valid = OBJECTS.get(verb)
  if (valid === undefined || (verb === "list" && word === undefined))
    return null
  const object = valid.find((o) => word === o || word === `${o}s`)
  if (object !== undefined) return object
  const choices = valid.join(", ")
  return {
    error:
      word === undefined
        ? `winvm ${verb} needs an object: ${choices}`
        : `winvm ${verb} has no object "${word}" — use one of: ${choices}`,
  }
}

export function instanceName(args: Args): string {
  return args.flags.get("instance") ?? process.env.WINVM_INSTANCE ?? "default"
}

export function imageName(args: Args): string {
  return args.flags.get("image") ?? process.env.WINVM_IMAGE ?? "win11-arm64"
}

export function isValidImageName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)
}

export function isValidInstanceName(name: string): boolean {
  return isValidImageName(name)
}
