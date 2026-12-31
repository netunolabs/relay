import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Page, Problem } from "./pages.ts"

interface Reader {
  configFrom(value: unknown): unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The JSON of the pages, and the `netuno-relay.json` among it as the installed CLI reads it. */
export async function badConfigs(
  pages: Page[],
  app: string,
): Promise<Problem[]> {
  const from = createRequire(join(app, "package.json"))
  const at = from.resolve("@netunolabs/relay/config")
  const { configFrom }: Reader = await import(pathToFileURL(at).href)
  return pages.flatMap(({ file, fences }) =>
    fences
      .filter(({ lang }) => lang === "json")
      .flatMap(({ line, code }) => {
        try {
          const value: unknown = JSON.parse(code)
          const isConfig =
            isObject(value) && "name" in value && "origins" in value
          // `"<your name>"` is for the reader to fill in.
          if (isConfig && !code.includes('"<')) configFrom(value)
          return []
        } catch (e) {
          return [{ file, line, what: (e as Error).message }]
        }
      }),
  )
}
