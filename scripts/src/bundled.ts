import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { OUT, RELAY } from "./packages.ts"

const LISTS = join(OUT, "bundled")
const HOISTED = join(RELAY, "node_modules/.pnpm/node_modules")
const CSS_IMPORT = /@import\s+"([^"]+)"/g

const listOf = (build: string) => join(LISTS, `${build}.json`)

/** The folder of an installed package, even one that only another package uses. */
export const folderOf = (name: string): string =>
  realpathSync(join(HOISTED, name))

/** The files that a build took something from, relative to the root of the relay. */
export const bundledIn = (build: string): string[] =>
  JSON.parse(readFileSync(listOf(build), "utf8"))

export function writeBundled(build: string, files: Iterable<string>): void {
  const all = [...new Set(files)].map((file) => relative(RELAY, file)).sort()
  mkdirSync(LISTS, { recursive: true })
  writeFileSync(listOf(build), `${JSON.stringify(all, null, 2)}\n`)
}

/** An `@import` is resolved before the bundler, which does not say where that CSS came from. */
function withImports(file: string): string[] {
  if (!file.endsWith(".css") || file.includes("/node_modules/")) return [file]
  const imports = [...readFileSync(file, "utf8").matchAll(CSS_IMPORT)]
  const found = imports.flatMap(([, id = ""]) =>
    id.startsWith(".")
      ? withImports(resolve(dirname(file), id))
      : [join(folderOf(id), "index.css")],
  )
  return [file, ...found]
}

/** The helper that the bundler itself adds has an id like `\0vite/preload-helper.js`. */
function fileOf(id: string): string {
  if (isAbsolute(id)) return id
  const [name = "", ...rest] = id.replace("\0", "").split("/")
  return join(folderOf(name), ...rest)
}

interface Output {
  /** Only a `chunk` has them. */
  modules?: Record<string, { renderedLength: number }>
  /** Where a file copied as is came from, relative to the folder of the build. */
  originalFileNames?: string[]
}

/** The plugin for Rolldown, and for Vite, that lists what the build takes. */
export function listBundled(build: string) {
  const files = new Set<string>()
  return {
    name: "list-bundled",
    generateBundle(_options: unknown, bundle: Record<string, Output>) {
      for (const { modules = {}, originalFileNames = [] } of Object.values(
        bundle,
      )) {
        for (const [id, { renderedLength }] of Object.entries(modules))
          if (renderedLength > 0 || id.endsWith(".css"))
            for (const file of withImports(fileOf(id))) files.add(file)
        for (const file of originalFileNames) files.add(resolve(file))
      }
      writeBundled(build, files)
    },
  }
}
