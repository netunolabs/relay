import {
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { manifestIn, PACKAGES, type Package, run } from "./packages.ts"

const SOURCE = join(import.meta.dirname, "../app")
/** What the app uses on its own, and none of the three declares. */
const OWN = [
  ...["react-dom", "@tiptap/react", "@tiptap/starter-kit"],
  ...["@types/node", "@types/react", "@types/react-dom"],
]

function link(app: string, { dir }: Package, name: string) {
  const to = join(app, "node_modules", name)
  if (existsSync(to)) return
  mkdirSync(dirname(to), { recursive: true })
  symlinkSync(realpathSync(join(dir, "node_modules", name)), to)
}

async function unpack(app: string, { name, tarball }: Package) {
  const to = join(app, "node_modules", name)
  mkdirSync(to, { recursive: true })
  await run("tar", ["xzf", tarball, "-C", to, "--strip-components=1"])
}

/** Builds the app of someone who installs: the three packages, plus only what they declare. */
export async function installInto(app: string): Promise<void> {
  cpSync(SOURCE, app, { recursive: true })
  for (const from of PACKAGES) {
    await unpack(app, from)
    const { dependencies, peerDependencies } = manifestIn(app, from.name)
    for (const name of Object.keys({ ...dependencies, ...peerDependencies }))
      link(app, from, name)
  }
  const [client] = PACKAGES
  if (client) for (const name of OWN) link(app, client, name)
}

/** The app that `pack.ts` built for the tests. */
export function appHere(): string {
  const { RELAY_APP } = process.env
  if (!RELAY_APP)
    throw new Error("there is no app to test: run `just pack`, which builds it")
  return RELAY_APP
}
