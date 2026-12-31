import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

const read = (path: string) =>
  readFileSync(join(import.meta.dirname, path), "utf8")

const CONTRACT = "../../contract/src"
const contract = readdirSync(join(import.meta.dirname, CONTRACT))
  .filter((file) => file.endsWith(".ts"))
  .map((file) => read(`${CONTRACT}/${file}`))
  .join("\n\n")

/** The body of each type of the contract, without its comments and texts. */
const bodies = new Map(
  Array.from(
    contract
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*|"[^"\n]*"/g, "")
      .matchAll(
        /^export (?:interface|type) (\w+)([\s\S]*?)(?=\n\n|\nexport )/gm,
      ),
    ([, name = "", body = ""]) => [name, body] as const,
  ),
)

const wordsOf = (text: string) => new Set(text.match(/\b[A-Z]\w+/g))

test("a server written against `/protocol` can name every type inside the ones it exports", () => {
  const exported = [
    ...wordsOf(read("../src/protocol.ts").replace(/^\s*\/\/.*$/gm, "")),
  ].filter((name) => bodies.has(name))
  expect(exported).toContain("ConversationFrame")
  const inside = exported.flatMap((name) =>
    [...wordsOf(bodies.get(name) ?? "")].filter((other) => bodies.has(other)),
  )
  const missing = [...new Set(inside)].filter(
    (name) => !exported.includes(name),
  )
  expect(missing).toEqual([])
})
