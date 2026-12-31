import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { publint } from "publint"
import { formatMessage } from "publint/utils"
import { PACKAGES, run } from "../src/packages.ts"

const ATTW = join(import.meta.dirname, "../node_modules/.bin/attw")
const OPTIONS = [
  ...["--profile", "esm-only", "--no-definitely-typed"],
  // The SQL is read from disk: it is not a module, and has no types.
  ...["--exclude-entrypoints", "./schema.sql"],
]

for (const { name, tarball } of PACKAGES) {
  test(`${name}: publint finds nothing to fix`, async () => {
    const { buffer } = new Uint8Array(readFileSync(tarball))
    const { messages, pkg } = await publint({ pack: { tarball: buffer } })
    assert.deepEqual(
      messages.map((message) => formatMessage(message, pkg)),
      [],
    )
  })

  test(`${name}: each entry point finds its types`, async () => {
    await run(ATTW, [tarball, ...OPTIONS]).catch((e) => assert.fail(e.stdout))
  })
}
