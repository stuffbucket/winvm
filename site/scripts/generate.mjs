import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, posix, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import GithubSlugger from "github-slugger"

export const REPO_URL = "https://github.com/stuffbucket/winvm"
export const REPO_REF = "main"
export const BASE = "/winvm"
export const PUBLIC_DOCS = [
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
]
const ICON = "apps/viewer/src-tauri/icons/32x32.png"
const LANDING = "site/landing.md"
const SITE_HIDE_START = "<!-- site:hide:start -->"
const SITE_HIDE_END = "<!-- site:hide:end -->"

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const FENCE = /^\s*(```|~~~)/

export function docNames(root) {
  const dir = join(root, "docs")
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name.replace(/\.md$/, ""))
}

export function docOrder(root) {
  const names = new Set(docNames(root))
  for (const name of PUBLIC_DOCS) {
    if (!names.has(name))
      throw new Error(`PUBLIC_DOCS names missing docs/${name}.md`)
  }
  return [...PUBLIC_DOCS]
}

export function publicRoutes() {
  return ["/", ...PUBLIC_DOCS.map((name) => `/${name}/`)]
}

export function anchorsOf(markdown) {
  const slugger = new GithubSlugger()
  const anchors = new Set()
  let fenced = false
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced
    if (fenced) continue
    const match = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)
    if (match) anchors.add(slugger.slug(plainText(match[1])))
  }
  return anchors
}

export function plainText(value) {
  return value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .trim()
}

export function repoSourceUrl(repoPath, hash = "", image = false) {
  const clean = repoPath.replace(/\/$/, "")
  if (image)
    return `https://raw.githubusercontent.com/stuffbucket/winvm/${REPO_REF}/${clean}`
  return `${REPO_URL}/blob/${REPO_REF}/${clean}${hash}`
}

export function rewriteTarget(
  target,
  {
    root,
    repoDocs,
    publicDocs,
    anchors,
    sourceDir,
    source,
    problems,
    image = false,
  },
) {
  if (target === "" || target.startsWith("/") || SCHEME.test(target))
    return target
  if (target.startsWith("#")) {
    const own = anchors.get(source)
    if (own && !own.has(decodeURIComponent(target.slice(1))))
      problems.push(`${source}: no heading for ${target}`)
    return target
  }
  const hashAt = target.indexOf("#")
  const path = hashAt < 0 ? target : target.slice(0, hashAt)
  const hash = hashAt < 0 ? "" : target.slice(hashAt)
  const resolved = posix.normalize(posix.join(sourceDir, path))
  if (resolved.startsWith("..")) {
    problems.push(`${source}: ${target} points outside the repository`)
    return target
  }

  const page =
    resolved === "README.md"
      ? "README.md"
      : repoDocs.has(resolved)
        ? resolved
        : null
  if (page) {
    if (hash && !anchors.get(page)?.has(decodeURIComponent(hash.slice(1)))) {
      problems.push(`${source}: ${target} (no heading ${hash} in ${page})`)
    }
    if (page === "README.md" || publicDocs.has(page))
      return `${BASE}/${pageSlug(page)}${hash}`
    return repoSourceUrl(page, hash)
  }

  const abs = join(root, resolved)
  if (!existsSync(abs))
    problems.push(`${source}: ${target} (no such file: ${resolved})`)
  const isDir = existsSync(abs) && statSync(abs).isDirectory()
  if (image) return repoSourceUrl(resolved, "", true)
  if (isDir)
    return `${REPO_URL}/tree/${REPO_REF}/${resolved.replace(/\/$/, "")}${hash}`
  return repoSourceUrl(resolved, hash)
}

export function pageSlug(repoPath) {
  if (repoPath === "README.md") return ""
  return `${repoPath.replace(/^docs\//, "").replace(/\.md$/, "")}/`
}

export function rewriteLinks(markdown, context) {
  let fenced = false
  return markdown
    .split("\n")
    .map((line) => {
      if (FENCE.test(line)) {
        fenced = !fenced
        return line
      }
      if (fenced) return line
      const inline = line.replace(
        /(!?)(\]\()([^)\s]*)((?:\s+"[^"]*")?\))/g,
        (_, bang, open, target, close) =>
          `${bang}${open}${rewriteTarget(target, {
            ...context,
            image: bang === "!",
          })}${close}`,
      )
      return inline.replace(
        /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)/,
        (_, prefix, target) => `${prefix}${rewriteTarget(target, context)}`,
      )
    })
    .join("\n")
}

export function stripSiteHidden(markdown) {
  const lines = []
  let hidden = false
  for (const line of markdown.split("\n")) {
    if (line.trim() === SITE_HIDE_START) {
      if (hidden) throw new Error(`nested ${SITE_HIDE_START}`)
      hidden = true
      continue
    }
    if (line.trim() === SITE_HIDE_END) {
      if (!hidden) throw new Error(`${SITE_HIDE_END} without a start marker`)
      hidden = false
      continue
    }
    if (!hidden) lines.push(line)
  }
  if (hidden) throw new Error(`${SITE_HIDE_START} without an end marker`)
  return lines.join("\n")
}

const yamlString = (value) => JSON.stringify(value)

function page({ title, editPath, body, frontmatter = "" }) {
  const fields = {
    title: yamlString(title),
    editUrl: yamlString(`${REPO_URL}/edit/${REPO_REF}/${editPath}`),
  }
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`)
  if (frontmatter) lines.push(frontmatter.trimEnd())
  return `---\n${lines.join("\n")}\n---\n\n${body}`
}

export function splitFrontmatter(source) {
  const match = source.match(/^---\n([\s\S]*?)\n---\n/)
  if (!match) return { frontmatter: "", body: source }
  return { frontmatter: match[1], body: source.slice(match[0].length) }
}

export function checkSiteLinks(html, { root, anchors, source, problems }) {
  for (const [, file] of html.matchAll(
    new RegExp(`src="${BASE}/([^"]+)"`, "g"),
  ))
    if (!existsSync(join(root, "site/public", file)))
      problems.push(`${source}: no such file: site/public/${file}`)
  const routes = new Set(publicRoutes())
  for (const [, route, hash] of html.matchAll(
    new RegExp(`(?:href|link)[=:]\\s*"?${BASE}(/[^"#\\s]*)(#[^"\\s]*)?`, "g"),
  )) {
    if (!routes.has(route)) {
      problems.push(`${source}: ${BASE}${route} is not a public page`)
      continue
    }
    const repoPath =
      route === "/" ? "README.md" : `docs${route.slice(0, -1)}.md`
    if (hash && !anchors.get(repoPath)?.has(hash.slice(1)))
      problems.push(`${source}: no heading ${hash} in ${repoPath}`)
  }
}

export function splitTitle(source, fallback) {
  let fenced = false
  const lines = source.split("\n")
  for (let index = 0; index < lines.length; index++) {
    if (FENCE.test(lines[index])) fenced = !fenced
    if (fenced) continue
    const match = lines[index].match(/^#\s+(.+?)\s*$/)
    if (match) {
      const body = [...lines.slice(0, index), ...lines.slice(index + 1)]
        .join("\n")
        .replace(/^\s*\n/, "")
      return { title: plainText(match[1]), body }
    }
  }
  return { title: fallback, body: source }
}

export function generate(root, outDir) {
  docOrder(root)
  const names = docNames(root)
  const sources = new Map([
    ["README.md", readFileSync(join(root, "README.md"), "utf8")],
  ])
  for (const name of names) {
    sources.set(
      `docs/${name}.md`,
      readFileSync(join(root, "docs", `${name}.md`), "utf8"),
    )
  }
  const repoDocs = new Set(
    [...sources.keys()].filter((key) => key !== "README.md"),
  )
  const publicDocs = new Set(PUBLIC_DOCS.map((name) => `docs/${name}.md`))
  const anchors = new Map(
    [...sources].map(([repoPath, source]) => [repoPath, anchorsOf(source)]),
  )
  const problems = []

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  for (const [repoPath, source] of sources) {
    const isReadme = repoPath === "README.md"
    const { title, body } = splitTitle(source, isReadme ? "winvm" : repoPath)
    const rewritten = rewriteLinks(body, {
      root,
      repoDocs,
      publicDocs,
      anchors,
      sourceDir: posix.dirname(repoPath),
      source: repoPath,
      problems,
    })
    if (!isReadme && !publicDocs.has(repoPath)) continue

    const landing = isReadme
      ? splitFrontmatter(readFileSync(join(root, LANDING), "utf8"))
      : { frontmatter: "", body: "" }
    if (isReadme)
      checkSiteLinks(`${landing.frontmatter}\n${landing.body}`, {
        root,
        anchors,
        source: LANDING,
        problems,
      })
    const text = page({
      title,
      editPath: repoPath,
      frontmatter: landing.frontmatter,
      body: landing.body + stripSiteHidden(rewritten),
    })
    const file = join(
      outDir,
      isReadme ? "index.md" : repoPath.replace(/^docs\//, ""),
    )
    writeFileSync(file, text)
  }
  return { pages: publicDocs.size + 1, problems, routes: publicRoutes() }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const here = dirname(fileURLToPath(import.meta.url))
  const root = resolve(here, "../..")
  const site = resolve(here, "..")
  const { pages, problems } = generate(root, join(site, "src/content/docs"))
  mkdirSync(join(site, "public"), { recursive: true })
  copyFileSync(join(root, ICON), join(site, "public/favicon.png"))
  console.log(`generated ${pages} public pages from README.md and docs/`)
  for (const problem of problems)
    console.warn(`warning: broken link in ${problem}`)
  if (problems.length && process.env.SITE_STRICT_LINKS === "1") {
    console.error(
      `${problems.length} broken link(s); SITE_STRICT_LINKS=1 makes them fatal`,
    )
    process.exit(1)
  }
}
