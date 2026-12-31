import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { build } from "esbuild"

const SOURCE = join(import.meta.dirname, "../../worker")
const CODE = "index.js"

interface Bundle {
  /** The text of the code and of its map, by the name of the file. */
  made: Map<string, string>
  /** The sources. */
  files: string[]
}

/** Bundles the Worker into one file, with the same choices as wrangler, and lists its sources. */
async function bundle(): Promise<Bundle> {
  const { outputFiles, metafile } = await build({
    absWorkingDir: SOURCE,
    ...{ entryPoints: ["src/index.ts"], outfile: CODE },
    ...{ bundle: true, write: false, format: "esm", target: "es2024" },
    // wrangler reads it to make the one that it uploads. A stack trace only needs the lines.
    ...{ sourcemap: "linked", sourcesContent: false },
    metafile: true,
    ...{ keepNames: true, conditions: ["workerd", "worker", "browser"] },
    define: { "process.env.NODE_ENV": '"production"' },
    external: ["cloudflare:*"],
  })
  const files = Object.values(metafile.outputs)
    .flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([file]) => resolve(SOURCE, file))
  const made = new Map<string, string>()
  for (const { path, text } of outputFiles) made.set(basename(path), text)
  return { made, files }
}

export async function compile(): Promise<string> {
  const code = (await bundle()).made.get(CODE)
  if (code === undefined) throw new Error("esbuild did not return the Worker")
  return code
}

/** Leaves the built Worker, its map and its generic config in `dir`. Returns the files that went into it. */
export async function buildInto(dir: string): Promise<string[]> {
  const { made, files } = await bundle()
  const generic = readFileSync(join(SOURCE, "wrangler.jsonc"), "utf8")
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of made) writeFileSync(join(dir, name), text)
  writeFileSync(
    join(dir, "wrangler.jsonc"),
    generic.replace('"main": "src/index.ts"', `"main": "${CODE}"`),
  )
  return files
}
