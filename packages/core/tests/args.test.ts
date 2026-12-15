import { describe, expect, it } from "bun:test"

import {
  isValidImageName,
  isValidInstanceName,
  objectOf,
  parseArgs,
} from "../src/args"

describe("parseArgs", () => {
  it("takes --key=value whole: empty, or starting with -, as markdown does", () => {
    const a = parseArgs([
      "note",
      "x",
      "--title=",
      "--text=- item\n- two",
      "--tags=a,b",
      "--json",
    ])
    expect(a.flags.get("title")).toBe("")
    expect(a.flags.get("text")).toBe("- item\n- two")
    expect(a.flags.get("tags")).toBe("a,b")
    expect(a.flags.get("json")).toBe("true")
    expect(a.positional).toEqual(["note", "x"])
  })
  it("splits at the first = only", () => {
    expect(parseArgs(["--text=a=b"]).flags.get("text")).toBe("a=b")
  })
  it("takes a lone - as a flag's value: standard input", () => {
    const a = parseArgs(["note", "x", "--text", "-", "--json"])
    expect(a.flags.get("text")).toBe("-")
    expect(a.positional).toEqual(["note", "x"])
    expect(parseArgs(["--force", "-i", "dev"]).flags.get("force")).toBe("true")
  })
  it("leaves the two-word form, single-dash words and the -- passthrough alone", () => {
    const a = parseArgs([
      "--image",
      "foo",
      "--ephemeral",
      "-i",
      "dev",
      "key=value",
      "--",
      "--x=1",
    ])
    expect(a.flags.get("image")).toBe("foo")
    expect(a.flags.get("ephemeral")).toBe("true")
    expect(a.flags.get("instance")).toBe("dev")
    expect(a.positional).toEqual(["key=value"])
    expect(a.rest).toEqual(["--x=1"])
    expect(a.flags.has("x")).toBe(false)
  })
})

describe("isValidImageName", () => {
  it("accepts plain names", () => {
    for (const n of ["win11-arm64", "win11-arm64-v2", "a", "img_1.2"])
      expect(isValidImageName(n)).toBe(true)
  })
  it("rejects anything that could resolve outside its own directory", () => {
    for (const n of [
      "",
      ".",
      "..",
      "../images/win11-arm64",
      "a/b",
      "-x",
      ".hidden",
      "a b",
    ]) {
      expect(isValidImageName(n)).toBe(false)
    }
  })
})

describe("isValidInstanceName", () => {
  it("takes a plain name for a new instance, as the app checks it", () => {
    for (const n of ["default", "polish-test", "demo_2", "a.b"])
      expect(isValidInstanceName(n)).toBe(true)
    for (const n of ["", "-i", ".x", "a b", "a/b", "x".repeat(65)])
      expect(isValidInstanceName(n)).toBe(false)
  })
})

describe("objectOf", () => {
  it("takes an object singular or plural, and none for list alone or a verb without objects", () => {
    expect(objectOf("list", "saves")).toBe("save")
    expect(objectOf("list", "save")).toBe("save")
    expect(objectOf("list", "snapshots")).toBe("snapshot")
    expect(objectOf("delete", "saves")).toBe("save")
    expect(objectOf("edit", "save")).toBe("save")
    expect(objectOf("list", undefined)).toBeNull()
    expect(objectOf("save", "rm")).toBeNull()
    expect(objectOf("constructor", "save")).toBeNull()
    expect(objectOf(undefined, undefined)).toBeNull()
  })
  it("names the valid objects when one is missing or unknown", () => {
    expect(objectOf("delete", undefined)).toEqual({
      error: "winvm delete needs an object: save",
    })
    expect(objectOf("delete", "snapshot")).toEqual({
      error: 'winvm delete has no object "snapshot" — use one of: save',
    })
    expect(objectOf("list", "machines")).toEqual({
      error: 'winvm list has no object "machines" — use one of: save, snapshot',
    })
  })
})
