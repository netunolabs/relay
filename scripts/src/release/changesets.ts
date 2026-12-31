import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PACKAGES, RELAY } from "../packages.ts"

const FOLDER = join(RELAY, ".changeset")
const HEAD = /^---\n([\s\S]*?)\n?---\n([\s\S]*)$/
const BUMP = /^["']?([^"':]+)["']?:\s*(\w+)\s*$/

/** The changes that wait for a release, by the name of their file. */
export const waiting = (): Map<string, string> =>
  new Map(
    readdirSync(FOLDER)
      .filter((file) => file.endsWith(".md") && file !== "README.md")
      .map((file) => [file, readFileSync(join(FOLDER, file), "utf8")]),
  )

interface Changeset {
  bumps: { name: string; bump: string }[]
  note: string
}

function parsed(text: string): Changeset | null {
  const [, head, note = ""] = HEAD.exec(text) ?? []
  if (head === undefined) return null
  // `changeset --empty` writes `{}`.
  const lines = head.split("\n").filter((line) => line && line !== "{}")
  const bumps = lines.map((line) => {
    const [, name = line, bump = ""] = BUMP.exec(line) ?? []
    return { name, bump }
  })
  return { bumps, note: note.trim() }
}

/** What is wrong with a changeset, or null. An empty one releases nothing, and is fine. */
export function flawOf(text: string): string | null {
  const changeset = parsed(text)
  if (!changeset) return "it does not start with the packages, in ---"
  const names = PACKAGES.map(({ name }) => name)
  for (const { name, bump } of changeset.bumps) {
    if (!names.includes(name))
      return `${name} is not published: name the package that carries it (${names.join(", ")})`
    if (bump === "major")
      return "while the version is 0.x, a breaking change is a `minor`"
    if (bump !== "minor" && bump !== "patch")
      return `${name} asks for "${bump}": use minor or patch`
  }
  if (changeset.bumps.length && !changeset.note)
    return "it does not say what changed"
  return null
}

/**
 * The version that these changesets lead to, or null. `changeset status` also says it, but fails
 * in a checkout with no local `main`.
 */
export function nextVersion(version: string, texts: string[]): string | null {
  const bumps = new Set(
    texts.flatMap((text) => parsed(text)?.bumps ?? []).map(({ bump }) => bump),
  )
  const [major = 0, minor = 0, patch = 0] = version.split(/[.-]/).map(Number)
  if (bumps.has("major")) return `${major + 1}.0.0`
  if (bumps.has("minor")) return `${major}.${minor + 1}.0`
  if (bumps.has("patch")) return `${major}.${minor}.${patch + 1}`
  return null
}
