import assert from "node:assert/strict"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { appHere } from "../src/app.ts"
import { FILE, noticeIn, othersIn, rootNotices } from "../src/notices.ts"
import { PACKAGES, RELAY } from "../src/packages.ts"

const app = appHere()
const textIn = (file: string) => readFileSync(file, "utf8")

test("the root notices cover what is here and in the packages", () => {
  const next =
    "Check the license of what changed, and run `just pack --notices` to accept it."
  assert.ok(textIn(join(RELAY, FILE)) === rootNotices(), next)
})

for (const one of PACKAGES) {
  const at = (file: string) => join(app, "node_modules", one.name, file)

  test(`${one.name}: carries the license of the project`, () => {
    assert.equal(textIn(at("LICENSE")), textIn(join(RELAY, "LICENSE")))
  })

  test(`${one.name}: carries a notice for each project whose code is in it`, (t) => {
    const others = othersIn(one)
    const text = existsSync(at(FILE)) ? textIn(at(FILE)) : ""
    const told = [...text.matchAll(/^## (.+)$/gm)]
    assert.deepEqual(
      told.flatMap(([, names = ""]) => names.split(", ")),
      others,
    )
    t.diagnostic(others.join(", ") || "no code from other projects")
  })
}

/** A folder like that of an npm package, removed at the end of the test. */
function packageAt(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "relay-notices-"))
  t.after(() => rmSync(folder, { recursive: true }))
  const put = (file: string, text: string) =>
    writeFileSync(join(folder, file), text)
  return { folder, put }
}

test("the link of a notice opens, in every form that npm accepts", (t) => {
  const { folder, put } = packageAt(t)
  put("LICENSE", "Do what you want.\n")
  const link = "https://github.com/owner/other.js"
  for (const repository of [
    ...["owner/other.js", "github:owner/other.js", link],
    { type: "git", url: `git+${link}.git` },
  ]) {
    const manifest = { name: "other", license: "MIT", repository }
    put("package.json", JSON.stringify(manifest))
    assert.deepEqual(noticeIn(folder).links, [link])
  }
})

test("a package without its license, or the license text, stops everything", (t) => {
  const { folder, put } = packageAt(t)
  const manifest = { name: "other", repository: "https://example.com/other" }
  const refused = /other goes inside a package, and its license/

  put("package.json", JSON.stringify({ ...manifest, license: "MIT" }))
  assert.throws(() => noticeIn(folder), refused)
  put("LICENSE", "Do what you want.\n")
  assert.equal(noticeIn(folder).text, "Do what you want.")
  put("package.json", JSON.stringify(manifest))
  assert.throws(() => noticeIn(folder), refused)
})
