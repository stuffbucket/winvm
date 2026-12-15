import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import {
  anchorsOf,
  BASE,
  checkSiteLinks,
  generate,
  PUBLIC_DOCS,
  publicRoutes,
  REPO_URL,
  rewriteTarget,
  splitFrontmatter,
  splitTitle,
  stripSiteHidden,
} from "./generate.mjs"

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)))

const context = (overrides = {}) => ({
  root: ROOT,
  repoDocs: new Set(["docs/setup.md", "docs/development.md"]),
  publicDocs: new Set(["docs/setup.md"]),
  anchors: new Map([
    ["docs/setup.md", anchorsOf("# Setting up\n\n## Install")],
    ["docs/development.md", anchorsOf("# Development\n\n## Quality gates")],
  ]),
  sourceDir: "docs",
  source: "docs/setup.md",
  problems: [],
  ...overrides,
})

test("the public route set and sidebar order are explicit", () => {
  assert.deepEqual(PUBLIC_DOCS, [
    "setup",
    "screen",
    "saves",
    "files",
    "jobs",
    "pool",
    "background",
    "cua",
    "agent",
    "gui",
  ])
  assert.deepEqual(publicRoutes(), [
    "/",
    "/setup/",
    "/screen/",
    "/saves/",
    "/files/",
    "/jobs/",
    "/pool/",
    "/background/",
    "/cua/",
    "/agent/",
    "/gui/",
  ])
})

test("generation emits only the root and public allowlist", () => {
  const out = mkdtempSync(join(tmpdir(), "winvm-site-"))
  try {
    const result = generate(ROOT, out)
    assert.deepEqual(result.problems, [])
    assert.deepEqual(result.routes, publicRoutes())
    assert.deepEqual(readdirSync(out).sort(), [
      "agent.md",
      "background.md",
      "cua.md",
      "files.md",
      "gui.md",
      "index.md",
      "jobs.md",
      "pool.md",
      "saves.md",
      "screen.md",
      "setup.md",
    ])
    assert.doesNotMatch(
      readFileSync(join(out, "index.md"), "utf8"),
      /## Development/,
    )
    for (const excluded of [
      "development.md",
      "devices-and-auth.md",
      "release-runbook.md",
      "windows-vm-qemu.md",
    ]) {
      assert.ok(!readdirSync(out).includes(excluded))
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("the home page is the landing hero and sections, then the README", () => {
  const out = mkdtempSync(join(tmpdir(), "winvm-site-"))
  try {
    generate(ROOT, out)
    const index = readFileSync(join(out, "index.md"), "utf8")
    const { frontmatter, body } = splitFrontmatter(index)
    assert.match(frontmatter, /^title: "winvm"$/m)
    assert.match(frontmatter, /^template: splash$/m)
    assert.match(frontmatter, /^hero:$/m)
    assert.ok(body.indexOf("landing-feature") < body.indexOf("## Requirements"))
    assert.doesNotMatch(body, /It exists to reproduce Windows-only bugs/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("checkSiteLinks reports unknown pages, headings and images", () => {
  const problems = []
  checkSiteLinks(
    [
      `<a href="${BASE}/setup/#install">`,
      `<a href="${BASE}/development/">`,
      `<a href="${BASE}/setup/#nope">`,
      `<img src="${BASE}/landing/missing.jpg">`,
      `link: ${BASE}/saves/`,
    ].join("\n"),
    {
      root: ROOT,
      anchors: new Map([["docs/setup.md", new Set(["install"])]]),
      source: "landing",
      problems,
    },
  )
  assert.deepEqual(problems, [
    "landing: no such file: site/public/landing/missing.jpg",
    `landing: ${BASE}/development/ is not a public page`,
    "landing: no heading #nope in docs/setup.md",
  ])
})

test("splitTitle extracts the first unfenced level-one heading", () => {
  assert.deepEqual(
    splitTitle("```md\n# example\n```\n# **Real** title\nBody", "Fallback"),
    {
      title: "Real title",
      body: "```md\n# example\n```\nBody",
    },
  )
})

test("public links use Pages and repo-only links use the main source", () => {
  const publicContext = context()
  assert.equal(
    rewriteTarget("setup.md#install", publicContext),
    `${BASE}/setup/#install`,
  )
  assert.equal(
    rewriteTarget("development.md#quality-gates", publicContext),
    `${REPO_URL}/blob/main/docs/development.md#quality-gates`,
  )
  assert.equal(
    rewriteTarget("https://github.com/stuffbucket/winvm", publicContext),
    "https://github.com/stuffbucket/winvm",
  )
  assert.deepEqual(publicContext.problems, [])
})

test("missing files and anchors are reported without inventing routes", () => {
  const broken = context()
  assert.equal(
    rewriteTarget("development.md#missing", broken),
    `${REPO_URL}/blob/main/docs/development.md#missing`,
  )
  assert.equal(
    rewriteTarget("not-there.md", broken),
    `${REPO_URL}/blob/main/docs/not-there.md`,
  )
  assert.deepEqual(broken.problems, [
    "docs/setup.md: development.md#missing (no heading #missing in docs/development.md)",
    "docs/setup.md: not-there.md (no such file: docs/not-there.md)",
  ])
})

test("site-only markers hide contributor copy without changing the README", () => {
  assert.equal(
    stripSiteHidden(
      "Public\n<!-- site:hide:start -->\nPrivate\n<!-- site:hide:end -->\nMore",
    ),
    "Public\nMore",
  )
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  assert.match(readme, /## Development/)
})
