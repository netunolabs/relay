import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { appHere } from "../src/app.ts"
import { NAMES, type Names, publicNames } from "../src/names.ts"

const linesOf = (names: Names) =>
  Object.entries(names).flatMap(([entry, all]) =>
    Object.entries(all).map(([name, kind]) => `${entry}: ${name} (${kind})`),
  )

test("the public names are the ones in `names.json`", async () => {
  const now = linesOf(await publicNames(appHere()))
  const known = linesOf(JSON.parse(readFileSync(NAMES, "utf8")))
  const changes = [
    ...now.filter((line) => !known.includes(line)).map((line) => `+ ${line}`),
    ...known.filter((line) => !now.includes(line)).map((line) => `- ${line}`),
  ]
  const next =
    "If this is on purpose, raise the version and run `just pack --names`."
  assert.equal(changes.length, 0, [...changes, next].join("\n"))
})
