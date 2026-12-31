import assert from "node:assert/strict"
import { test } from "node:test"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"
import { appHere } from "../src/app.ts"
import { manifestIn } from "../src/packages.ts"

const CLIENT = "@netunolabs/relay-client"
/** The limit of each entry point, in bytes, minified and compressed: its size and a little slack. */
const CEILINGS: Record<string, number> = {
  ".": 11_600,
  "./doc": 13_500,
  "./react": 12_100,
  "./react/doc": 14_100,
  "./socket": 2_000,
  "./tiptap": 18_700,
}

const app = appHere()
const { exports, peerDependencies = {} } = manifestIn(app, CLIENT)

/** An entry point as an app bundles it: its size, and the peers it asks for. */
async function bundled(entry: string) {
  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `export * from "${CLIENT}${entry.slice(1)}"`,
      resolveDir: app,
    },
    ...{ bundle: true, write: false, minify: true, format: "esm" },
    metafile: true,
    ...{ target: "es2023", external: Object.keys(peerDependencies) },
  })
  const imports = Object.values(metafile.outputs)
    .flatMap((output) => output.imports)
    .map(({ path }) => path)
  return {
    size: gzipSync(outputFiles[0]?.contents ?? "").byteLength,
    peers: [...new Set(imports)].sort(),
  }
}

test("every entry point of the client has a limit", () => {
  assert.deepEqual(Object.keys(CEILINGS), Object.keys(exports))
})

for (const [entry, ceiling] of Object.entries(CEILINGS))
  test(`${CLIENT}${entry.slice(1)} fits in ${ceiling} bytes`, async (t) => {
    const { size } = await bundled(entry)
    t.diagnostic(`${size} bytes`)
    assert.ok(size <= ceiling, `${size} bytes`)
  })

test("only an app that imports the doc pays for Yjs", async () => {
  assert.deepEqual((await bundled(".")).peers, [])
  const react = ["react", "react/jsx-runtime"]
  assert.deepEqual((await bundled("./react")).peers, react)
})
