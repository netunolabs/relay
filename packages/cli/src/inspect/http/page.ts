import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { extname, join } from "node:path"

/** In the installed CLI, the build puts it alongside. In the repository, it is the screen package's. */
const PLACES = [
  join(import.meta.dirname, "inspect"),
  join(import.meta.dirname, "../../../../inspect/dist"),
]
const INDEX = "index.html"

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
}

export interface File {
  type: string
  data: Buffer
}

const placeOfPage = () =>
  PLACES.find((place) => existsSync(join(place, INDEX))) ?? PLACES[0] ?? ""

/** A file of the screen, or null. Only the ones in its folder and in `assets/`, by name. */
export async function pageFile(
  path: string,
  place = placeOfPage(),
): Promise<File | null> {
  const name = path === "" || path === "/" ? INDEX : path.slice(1)
  const type = TYPES[extname(name)]
  if (!type || !/^(?:assets\/)?[\w-][\w.-]*$/.test(name)) return null
  const data = await readFile(join(place, name)).catch(() => null)
  return data && { type, data }
}
