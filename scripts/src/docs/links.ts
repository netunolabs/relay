import { posix } from "node:path"
import type { Page, Problem } from "./pages.ts"

export const REPO = "https://github.com/netunolabs/relay"

const INLINE = /!?\[(?:[^[\]]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g
const REFERENCE = /^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/g
const HTML = /\b(?:href|src)="([^"]+)"/g
const HEADING = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/
const NAMED = /<a\s+(?:id|name)="([^"]+)"/g
const HERE =
  /^https:\/\/(?:github\.com|raw\.githubusercontent\.com)\/netunolabs\/relay(?=$|[/#?])/
/** The pages of the repository that are not files. */
const SERVED =
  /^\/(?:issues|pulls|discussions|releases|actions|security|compare|commits|labels)(?:[/?#]|$)/
/** npm shows these pages too, where a relative link has nothing to be relative to. */
const ON_NPM = /^packages\/(?:cli|client|server)\/README\.md$/

/** The anchor that GitHub gives to a heading. */
export const slugOf = (heading: string): string =>
  heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    // In code, `<name>` is text and not a tag.
    .replace(/`[^`]*`/g, (code) => code.replace(/[<>]/g, ""))
    .replace(/<[^>]+>/g, "")
    .replace(/[`*]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replaceAll(" ", "-")

/** Every anchor of a page. A repeated heading gets a number. */
export function anchorsOf({ lines }: Page): Set<string> {
  const anchors = new Set<string>()
  for (const line of lines) {
    for (const [, name = ""] of line.matchAll(NAMED)) anchors.add(name)
    const [, heading] = HEADING.exec(line) ?? []
    if (!heading) continue
    const slug = slugOf(heading)
    let anchor = slug
    for (let n = 1; anchors.has(anchor); n++) anchor = `${slug}-${n}`
    anchors.add(anchor)
  }
  return anchors
}

interface Link {
  line: number
  to: string
}

const linksIn = ({ lines }: Page): Link[] =>
  lines.flatMap((text, index) => {
    const prose = text.replace(/`[^`]*`/g, "``")
    return [INLINE, REFERENCE, HTML].flatMap((form) =>
      [...prose.matchAll(form)].map(([, to = ""]) => ({ line: index + 1, to })),
    )
  })

/** The path inside the repository that a link opens, or null when it leaves it. */
function targetOf(from: string, to: string): string | null {
  const rest = HERE.test(to) ? to.replace(HERE, "") : null
  if (rest === null)
    return /^[a-z][a-z+.-]*:/i.test(to)
      ? null
      : posix.join(posix.dirname(from), to)
  if (SERVED.test(rest)) return null
  // A `?ref=` or a badge asks GitHub something: only the path is ours.
  const path = rest.replace(/^\/(?:(?:tree|blob|raw)\/)?main(?=\/|$|#)/, "")
  return path.replace(/^\//, "")
}

/** The links that open nothing in this repository, by file and by anchor. */
export function brokenLinks(pages: Page[], files: string[]): Problem[] {
  const folders = new Set([".", ""])
  for (const file of files)
    for (let at = posix.dirname(file); at !== "."; at = posix.dirname(at))
      folders.add(at)
  const known = new Set(files)
  const anchors = new Map(pages.map((page) => [page.file, anchorsOf(page)]))

  const flawOf = (from: string, to: string): string | null => {
    if (to.startsWith("#"))
      return anchors.get(from)?.has(to.slice(1)) ? null : "no such heading here"
    if (ON_NPM.test(from) && !/^[a-z][a-z+.-]*:/i.test(to))
      return `npm shows this page too: write ${REPO}/tree/main/…`
    const target = targetOf(from, to)
    if (target === null) return null
    const [path = "", anchor] = target.split("#")
    const clean = posix.normalize(path.replace(/\?.*$/, "") || ".")
    const at = clean.replace(/\/$/, "")
    const isFolder = folders.has(at)
    if (!isFolder && !known.has(at)) return `there is no ${at} here`
    if (!anchor) return null
    const page = isFolder ? posix.join(at, "README.md") : at
    // `#L10` points to a line of code, and `#readme` to the page of a folder.
    if (/^L\d+/.test(anchor) || (isFolder && anchor === "readme")) return null
    return anchors.get(page)?.has(anchor) ? null : `no such heading in ${page}`
  }

  return pages.flatMap((page) =>
    linksIn(page).flatMap(({ line, to }) => {
      const flaw = flawOf(page.file, decodeURI(to))
      return flaw ? [{ file: page.file, line, what: `${to}: ${flaw}` }] : []
    }),
  )
}
