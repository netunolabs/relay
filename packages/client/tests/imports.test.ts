import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { expect, test } from "vitest"

const root = resolve(import.meta.dirname, "..")
const contract = resolve(root, "../contract/src/index.ts")
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*"([^"]+)"/g

/** Every file an entry reaches, and the packages it asks for. */
function reach(entry: string) {
  const files = new Set<string>()
  const packages = new Set<string>()
  const visit = (file: string) => {
    if (files.has(file)) return
    files.add(file)
    for (const [, name = ""] of readFileSync(file, "utf8").matchAll(IMPORT))
      if (name.startsWith(".")) visit(resolve(dirname(file), name))
      else if (name === "@netunolabs/relay-contract") visit(contract)
      else packages.add(name)
  }
  visit(resolve(root, entry))
  return { files: [...files], packages: [...packages] }
}

test.each([
  ["src/index.ts", []],
  ["src/react/index.ts", ["react"]],
])("%s is on every screen, and does not bring Yjs along", (entry, allowed) => {
  const { files, packages } = reach(entry)
  expect(files.length).toBeGreaterThan(10)
  expect(packages).toEqual(allowed)
  expect(files.filter((f) => f.startsWith(resolve(root, "src/doc")))).toEqual(
    [],
  )
})
