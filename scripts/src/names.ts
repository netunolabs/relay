import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { entriesOf, manifestIn, PACKAGES } from "./packages.ts"

export const NAMES = join(import.meta.dirname, "../names.json")

/** The names that each entry point exports: a `value` exists at run time, a `type` only in the types. */
export type Names = Record<string, Record<string, "value" | "type">>

const DECLARED =
  /^export (?:declare )?(?:abstract )?(?:class|const|enum|function|interface|let|type) (\w+)/gm
const LISTED = /^export (?:type )?\{([^}]*)\}/gm

function typedIn(file: string): string[] {
  const text = readFileSync(file, "utf8")
  if (/^export \*/m.test(text))
    throw new Error(`there is an \`export *\` in ${file}: name each export`)
  const listed = [...text.matchAll(LISTED)].flatMap(([, names = ""]) =>
    names.split(",").flatMap((name) => /(\w+)\s*$/.exec(name)?.[1] ?? []),
  )
  const declared = [...text.matchAll(DECLARED)].map(([, name = ""]) => name)
  return [...new Set([...declared, ...listed])]
}

async function namesOf(file: string): Promise<Names[string]> {
  const values = Object.keys(await import(pathToFileURL(file).href))
  const typed = typedIn(file.replace(/\.js$/, ".d.ts"))
  const untyped = values.filter((name) => !typed.includes(name))
  if (untyped.length) throw new Error(`no type in ${file}: ${untyped}`)
  const kindOf = (name: string) => (values.includes(name) ? "value" : "type")
  return Object.fromEntries(typed.sort().map((name) => [name, kindOf(name)]))
}

/** The public names of the three packages, as whoever installs them sees them. */
export async function publicNames(app: string): Promise<Names> {
  const names: Names = {}
  for (const { name } of PACKAGES)
    for (const [path, to] of entriesOf(manifestIn(app, name)))
      if (to.endsWith(".js"))
        names[join(name, path)] = await namesOf(
          join(app, "node_modules", name, to),
        )
  return names
}
