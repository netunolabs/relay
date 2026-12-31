import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { describe, test } from "node:test"
import { RELAY } from "../../src/packages.ts"
import { flawOf, nextVersion, waiting } from "../../src/release/changesets.ts"
import { entriesIn, notesFrom } from "../../src/release/notes.ts"
import { outOfSync, synced, versionHere } from "../../src/release/sync.ts"

const CHANGELOG = `# @netunolabs/relay

## 0.2.0

### Minor Changes

- 1a2b3c4: \`relay start\` keeps the port.

  It asks for the same one again.

- 5d6e7f8: The rooms start faster.

### Patch Changes

- Updated dependencies

## 0.1.0

### Minor Changes

- 9a8b7c6: The first release.
`

/** A checkout with nothing installed, and a pnpm that talks as the real one does while it installs. */
function freshCheckout() {
  const folder = mkdtempSync(join(tmpdir(), "relay-release-"))
  for (const file of ["justfile", "package.json", "pnpm-lock.yaml"])
    copyFileSync(join(RELAY, file), join(folder, file))
  symlinkSync(join(RELAY, "scripts"), join(folder, "scripts"))
  const manifest = JSON.parse(readFileSync(join(RELAY, "package.json"), "utf8"))
  const [, version] = manifest.packageManager.split("@")
  const bin = join(folder, "bin")
  mkdirSync(bin)
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh\n[ "$1" = --version ] && echo ${version} || echo "Packages: +1"\n`,
    { mode: 0o755 },
  )
  const path = [bin, dirname(process.execPath), process.env.PATH]
  // The justfile looks for Node in the home folder, where there may be a real pnpm.
  const env = { ...process.env, HOME: folder, PATH: path.join(delimiter) }
  return { cwd: folder, env, encoding: "utf8" } as const
}

describe("the version", () => {
  test("is the same in every file that says it", () => {
    assert.deepEqual([...outOfSync(versionHere()).keys()], [])
  })

  test("goes to the pins, the internal packages and the Terraform examples", () => {
    const manifest = `{\n  "version": "0.1.0",\n  "dependencies": {\n    "@netunolabs/relay-client": "0.1.0",\n    "yjs": "0.1.0"\n  }\n}\n`
    const app = synced("examples/react/package.json", manifest, "0.2.0")
    assert.match(app, /"version": "0\.1\.0"/)
    assert.match(app, /"@netunolabs\/relay-client": "0\.2\.0"/)
    assert.match(app, /"yjs": "0\.1\.0"/)
    const worker = synced("packages/worker/package.json", manifest, "0.2.0")
    assert.match(worker, /"version": "0\.2\.0"/)
    const source = "github.com/netunolabs/relay//terraform?ref=v"
    assert.equal(synced("a.md", `${source}0.1.0`, "0.2.0"), `${source}0.2.0`)
  })

  test("leaves a workspace link alone", () => {
    const link = `{ "@netunolabs/relay-client": "workspace:*" }`
    assert.equal(synced("packages/cli/package.json", link, "0.2.0"), link)
  })
})

describe("a changeset", () => {
  const of = (head: string, note = "What changed.") =>
    flawOf(`---\n${head}\n---\n\n${note}\n`)

  test("names published packages, with minor or patch", () => {
    assert.equal(of(`"@netunolabs/relay": minor`), null)
    assert.equal(of(`'@netunolabs/relay-client': patch`), null)
  })

  test("can release nothing", () => {
    assert.equal(flawOf("---\n---\n"), null)
    assert.equal(flawOf("---\n{}\n---\n"), null)
  })

  test("does not name a package that nobody can install", () => {
    assert.match(of(`"@netunolabs/relay-worker": patch`) ?? "", /not published/)
  })

  test("does not jump to 1.0.0", () => {
    assert.match(of(`"@netunolabs/relay": major`) ?? "", /`minor`/)
  })

  test("says what changed", () => {
    assert.match(of(`"@netunolabs/relay": patch`, "") ?? "", /what changed/)
  })

  test("is right in all the files that wait", () => {
    for (const [file, text] of waiting()) assert.equal(flawOf(text), null, file)
  })
})

describe("the next version", () => {
  const of = (bump: string) =>
    `---\n"@netunolabs/relay": ${bump}\n---\n\nNote.\n`

  test("follows the largest of the changesets", () => {
    assert.equal(nextVersion("0.0.0", [of("minor")]), "0.1.0")
    assert.equal(nextVersion("0.1.2", [of("patch"), of("minor")]), "0.2.0")
    assert.equal(nextVersion("0.1.2", [of("patch")]), "0.1.3")
    assert.equal(nextVersion("0.4.1", [of("major"), of("patch")]), "1.0.0")
  })

  test("is all that `just release-next` prints, even if it has to install first", () => {
    const checkout = freshCheckout()
    try {
      const said = spawnSync("just", ["release-next"], checkout)
      assert.match(said.stderr, /Packages: \+1/)
      const next = nextVersion(versionHere(), [...waiting().values()])
      assert.equal(said.stdout, next ? `${next}\n` : "")
    } finally {
      rmSync(checkout.cwd, { recursive: true, force: true })
    }
  })

  test("does not exist without a change that releases", () => {
    assert.equal(nextVersion("0.1.2", []), null)
    assert.equal(nextVersion("0.1.2", ["---\n{}\n---\n"]), null)
  })
})

describe("the notes of a release", () => {
  test("come from the section of the version, without the hashes", () => {
    assert.deepEqual(entriesIn(CHANGELOG, "0.1.0"), ["The first release."])
    assert.deepEqual(entriesIn(CHANGELOG, "0.2.0"), [
      "`relay start` keeps the port.\n\n  It asks for the same one again.",
      "The rooms start faster.",
      "Updated dependencies",
    ])
    assert.deepEqual(entriesIn(CHANGELOG, "0.3.0"), [])
  })

  test("say once what changed in two packages", () => {
    const notes = notesFrom([
      ["relay", ["The rooms start faster.", "A new flag."]],
      ["relay-client", ["The rooms start faster."]],
    ])
    assert.equal(
      notes,
      "- **`relay`, `relay-client`:** The rooms start faster.\n- **`relay`:** A new flag.\n",
    )
  })
})
