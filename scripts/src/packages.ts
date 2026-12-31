import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

export const run = promisify(execFile)

export const RELAY = join(import.meta.dirname, "../..")

/** The folder for the `.tgz` files. */
export const OUT = join(RELAY, "dist")

export interface Manifest {
  name: string
  version: string
  homepage?: string
  bugs?: string
  repository?: { type: string; url: string; directory?: string }
  bin?: Record<string, string>
  /** A string is a file that is not code, like the SQL. */
  exports: Record<string, string | { types: string; default: string }>
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

export interface Package {
  /** The name of its folder in `packages/`. */
  folder: string
  dir: string
  name: string
  tarball: string
}

const read = (dir: string): Manifest =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))

export const manifestIn = (app: string, name: string): Manifest =>
  read(join(app, "node_modules", name))

/** The file of each entry point, as an `import` finds it. */
export const entriesOf = ({
  exports,
}: Manifest): [path: string, to: string][] =>
  Object.entries(exports).map(([path, to]) => [
    path,
    typeof to === "string" ? to : to.default,
  ])

export const PACKAGES: Package[] = ["client", "server", "cli"].map((folder) => {
  const dir = join(RELAY, "packages", folder)
  const { name, version } = read(dir)
  const file = `${name.replace("@", "").replace("/", "-")}-${version}.tgz`
  return { folder, dir, name, tarball: join(OUT, file) }
})
