import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { filesHere } from "../docs/pages.ts"
import { PACKAGES, RELAY } from "../packages.ts"

/** Changesets writes these on its own. Everything else that says the version follows them. */
const PUBLISHED = new Set(
  PACKAGES.map(({ folder }) => `packages/${folder}/package.json`),
)
const INTERNAL = /^packages\/[^/]+\/package\.json$/

/** The version of the three packages. */
export function versionHere(): string {
  const versions = [...PUBLISHED].map(
    (file) => JSON.parse(readFileSync(join(RELAY, file), "utf8")).version,
  )
  const [version] = versions
  if (new Set(versions).size !== 1)
    throw new Error(`the three packages disagree: ${versions.join(", ")}`)
  return version
}

/** A file with every mention of the version of the packages brought to this one. */
export function synced(file: string, text: string, version: string): string {
  if (file.endsWith(".md"))
    return text.replace(/(\?ref=v)\d+\.\d+\.\d+[\w.-]*/g, `$1${version}`)
  const pins = text.replace(
    /("@netunolabs\/relay(?:-client|-server)?": ")\d[^"]*(")/g,
    `$1${version}$2`,
  )
  // The internal packages travel inside the published ones, and the Worker says its own version.
  return INTERNAL.test(file) && !PUBLISHED.has(file)
    ? pins.replace(/^( {2}"version": ")[^"]*(")/m, `$1${version}$2`)
    : pins
}

/** The files where the version is not this one, with the text that they should have. */
export function outOfSync(version: string): Map<string, string> {
  const late = new Map<string, string>()
  for (const file of filesHere()) {
    if (!/(?:^|\/)package\.json$|\.md$/.test(file)) continue
    const text = readFileSync(join(RELAY, file), "utf8")
    const next = synced(file, text, version)
    if (next !== text) late.set(file, next)
  }
  return late
}

export function sync(version = versionHere()): string[] {
  const late = outOfSync(version)
  for (const [file, text] of late) writeFileSync(join(RELAY, file), text)
  return [...late.keys()]
}
