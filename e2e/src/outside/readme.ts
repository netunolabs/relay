import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "../steps.ts"

const RELAY = join(import.meta.dirname, "../../..")
const BLOCK = /^( *)```\w+\n\1\/\/ (\S+\.\w+)\n([\s\S]*?)^\1```$/gm

/** The whole files that a README shows: the first line of each one has its name. */
export function filesIn(text: string): Map<string, string> {
  const blocks = [...text.matchAll(BLOCK)]
  return new Map(
    blocks.map(([, indent = "", name = "", code = ""]) => [
      name,
      code.replaceAll(new RegExp(`^${indent}`, "gm"), ""),
    ]),
  )
}

/** The `netuno-relay.json` that a README shows: JSON has no place to write its own name. */
export function configIn(readme: string): Record<string, unknown> {
  const text = readFileSync(join(RELAY, readme), "utf8")
  const code = /^ *```json\n([\s\S]*?)^ *```$/m.exec(text)?.[1]
  if (!code) throw new Error(`${readme} no longer shows a netuno-relay.json`)
  return JSON.parse(code)
}

/** Puts a file of a README in an app, with its ports replaced by these. */
export function writeReadme(
  app: string,
  readme: string,
  name: string,
  ports: Record<number, number> = {},
) {
  const code = filesIn(readFileSync(join(RELAY, readme), "utf8")).get(name)
  if (!code) throw new Error(`${readme} no longer shows ${name}`)
  writeFileSync(join(app, name), withPorts(code, ports, name))
}

/** Replaces the ports written in a file, and throws if one is not in it. */
export function withPorts(
  code: string,
  ports: Record<number, number>,
  name: string,
): string {
  return Object.entries(ports).reduce((text, [from, to]) => {
    expect(text.includes(from), `${name} no longer uses port ${from}`)
    return text.replaceAll(from, `${to}`)
  }, code)
}
