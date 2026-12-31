import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { RELAY } from "../packages.ts"

/** Something wrong in a page, at a line that starts at 1. */
export interface Problem {
  file: string
  line: number
  what: string
}

export interface Fence {
  /** The line of the opening fence. */
  line: number
  lang: string
  code: string
  /** What the HTML comment right above it says: `<!-- check page: toast -->`. */
  mark: string | null
}

export interface Page {
  file: string
  /** The lines with the fences blanked, so that the numbers still match. */
  lines: string[]
  fences: Fence[]
}

// The notices are other people's text, and a changelog tells the names of its own time.
const SKIPPED = /(?:^|\/)(?:THIRD_PARTY_NOTICES|CHANGELOG)\.md$/
const OPEN = /^( *)(`{3,}|~{3,})\s*([\w-]*)/
const MARK = /^ *<!--\s*(.*?)\s*-->\s*$/

/** Splits a page into its prose and its code blocks. */
export function pageOf(file: string, text: string): Page {
  const lines = text.split("\n")
  const fences: Fence[] = []
  let open: { fence: Fence; indent: string; end: string } | null = null
  for (const [index, line] of lines.entries()) {
    if (open) {
      if (line.trim() === open.end) open = null
      else open.fence.code += `${line.replace(open.indent, "")}\n`
      lines[index] = ""
      continue
    }
    const [, indent = "", end, lang = ""] = OPEN.exec(line) ?? []
    if (!end) continue
    const [, mark = null] = MARK.exec(lines[index - 1] ?? "") ?? []
    const fence: Fence = { line: index + 1, lang, code: "", mark }
    fences.push(fence)
    open = { fence, indent, end }
    lines[index] = ""
  }
  return { file, lines, fences }
}

/** Every file that git tracks or would track, relative to the root. */
export const filesHere = (cwd = RELAY): string[] =>
  execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd, encoding: "utf8", maxBuffer: 1e8 },
  )
    .split("\n")
    .filter((file) => file && existsSync(join(cwd, file)))

export const pagesIn = (files: string[]): Page[] =>
  files
    .filter((file) => file.endsWith(".md") && !SKIPPED.test(file))
    .map((file) => pageOf(file, readFileSync(join(RELAY, file), "utf8")))
