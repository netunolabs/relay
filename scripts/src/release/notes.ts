import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PACKAGES } from "../packages.ts"

const SECTION = /^## /m
const ENTRY = /^- (?:[0-9a-f]{7,40}: )?([\s\S]*?)(?=\n- |\n### |(?![\s\S]))/gm

/** The entries of one version in a changelog that Changesets wrote. */
export function entriesIn(changelog: string, version: string): string[] {
  const section = changelog
    .split(SECTION)
    .find((text) => text.split("\n", 1)[0]?.trim() === version)
  if (section === undefined) return []
  return [...section.matchAll(ENTRY)].map(([, text = ""]) => text.trimEnd())
}

/** One list for the three packages: a change in two of them appears once, with both names. */
export function notesFrom(entries: [name: string, all: string[]][]): string {
  const known = new Map<string, string[]>()
  for (const [name, all] of entries)
    for (const text of all) known.set(text, [...(known.get(text) ?? []), name])
  if (!known.size) return "No change in the packages.\n"
  return [...known]
    .map(([text, names]) => {
      const where = names.map((name) => `\`${name}\``).join(", ")
      const [first = "", ...rest] = text.split("\n")
      return [`- **${where}:** ${first}`, ...rest].join("\n")
    })
    .join("\n")
    .concat("\n")
}

export const notesOf = (version: string): string =>
  notesFrom(
    PACKAGES.map(({ name, dir }) => {
      const file = join(dir, "CHANGELOG.md")
      const text = existsSync(file) ? readFileSync(file, "utf8") : ""
      return [name, entriesIn(text, version)]
    }),
  )
