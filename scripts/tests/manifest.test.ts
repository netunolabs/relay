import assert from "node:assert/strict"
import { globSync, readFileSync, statSync } from "node:fs"
import { isBuiltin } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { appHere } from "../src/app.ts"
import { FILE } from "../src/notices.ts"
import { entriesOf, manifestIn, PACKAGES, RELAY } from "../src/packages.ts"

const app = appHere()
const REPO = "https://github.com/netunolabs/relay"
const IMPORT =
  /^(?:import|export)\b[^"]*?\bfrom "([^".][^"]*)"|^import "([^".][^"]*)"|\bimport\("([^".][^"]*)"\)/gm

/** The package of an import: `yjs` of `yjs/dist/x`, and `@tiptap/pm` of `@tiptap/pm/state`. */
const packageOf = (id: string) =>
  id
    .split("/")
    .slice(0, id.startsWith("@") ? 2 : 1)
    .join("/")

function read(name: string) {
  const root = join(app, "node_modules", name)
  const manifest = manifestIn(app, name)
  const files = globSync("**/*.*", { cwd: root })
    .filter((path) => statSync(join(root, path)).isFile())
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }))
  return { root, manifest, files }
}

const versionIn = (file: string): string =>
  JSON.parse(readFileSync(file, "utf8")).version

test("all three have the same version, and so does the Worker that the CLI carries", () => {
  const versions = PACKAGES.map(({ name }) => manifestIn(app, name).version)
  versions.push(versionIn(join(RELAY, "packages/worker/package.json")))
  assert.equal(new Set(versions).size, 1, versions.join(", "))
})

test("the apps that show the packages ask for the current version", () => {
  const [{ name } = { name: "" }] = PACKAGES
  const { version } = manifestIn(app, name)
  for (const at of ["examples/react", "e2e/src/outside/app"]) {
    const text = readFileSync(join(RELAY, at, "package.json"), "utf8")
    const asked = [...text.matchAll(/"(@netunolabs\/[^"]+)": "([^"]+)"/g)]
    assert.ok(asked.length > 0, at)
    for (const [, which, is] of asked)
      assert.equal(is, version, `${at}: ${which}`)
  }
})

test("the Cloudflare button and the Terraform module point here", () => {
  for (const [folder, link] of [
    ["templates/cloudflare", `${REPO}/tree/main/templates/cloudflare`],
    ["terraform", `${REPO.replace("https://", "")}//terraform?ref=`],
  ] as const)
    assert.ok(
      readFileSync(join(RELAY, folder, "README.md"), "utf8").includes(link),
      link,
    )
})

for (const { name, folder } of PACKAGES) {
  const { root, manifest, files } = read(name)

  test(`${name}: points to its folder in the public repository`, () => {
    const { homepage, bugs, repository } = manifest
    assert.deepEqual(
      { homepage, bugs, repository },
      {
        homepage: `${REPO}/tree/main/packages/${folder}#readme`,
        bugs: `${REPO}/issues`,
        repository: {
          type: "git",
          url: `git+${REPO}.git`,
          directory: `packages/${folder}`,
        },
      },
    )
  })

  test(`${name}: its package.json does not point to the workspace`, () => {
    const text = JSON.stringify(manifest)
    assert.doesNotMatch(text, /"(?:workspace|catalog|link|file):|\/src\//)
    const files = [
      ...entriesOf(manifest).map(([, to]) => to),
      ...Object.values(manifest.bin ?? {}),
    ]
    for (const to of files) assert.match(to, /^\.\/dist\//)
  })

  test(`${name}: carries only the build`, () => {
    const extra = files
      .map(({ path }) => path)
      .filter((path) => !path.startsWith("dist/"))
    const allowed = [...["LICENSE", "README.md", "package.json"], FILE]
    assert.deepEqual(
      extra.filter((path) => !allowed.includes(path)),
      [],
    )
    const leaks = files.filter(({ text }) => text.includes(RELAY))
    assert.deepEqual(
      leaks.map(({ path }) => path),
      [],
    )
  })

  test(`${name}: declares everything it imports, in the code and in the types`, () => {
    const known = { ...manifest.dependencies, ...manifest.peerDependencies }
    const missing = files
      .filter(({ path }) =>
        /^dist\/(?!(?:worker|inspect)\/).*\.(?:d\.ts|js)$/.test(path),
      )
      .flatMap(({ path, text }) =>
        [...text.matchAll(IMPORT)]
          .map(([, from, bare, lazy]) => from ?? bare ?? lazy ?? "")
          .filter((id) => !isBuiltin(id) && !(packageOf(id) in known))
          .map((id) => `${path}: ${id}`),
      )
    assert.deepEqual(missing, [])
  })

  test(`${name}: has no \`@internal\` in the types`, () => {
    const types = files.filter(({ path }) => path.endsWith(".d.ts"))
    assert.ok(types.length > 0)
    for (const { path, text } of types)
      assert.doesNotMatch(text, /@internal/, path)
  })

  for (const [command, to] of Object.entries(manifest.bin ?? {}))
    test(`${name}: the ${command} command runs on its own`, () => {
      const file = join(root, to)
      assert.match(readFileSync(file, "utf8"), /^#!\/usr\/bin\/env node\n/)
      assert.equal(statSync(file).mode & 0o111, 0o111)
    })
}

test("what uses hooks says that it belongs in the browser", () => {
  const { manifest, root } = read("@netunolabs/relay-client")
  const files = new Map(entriesOf(manifest))
  for (const entry of ["./react", "./react/doc", "./tiptap"]) {
    const text = readFileSync(join(root, files.get(entry) ?? ""), "utf8")
    assert.match(text, /^"use client"/, entry)
  }
})
