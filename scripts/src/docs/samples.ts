import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import type { Names } from "../names.ts"
import { RELAY, run } from "../packages.ts"
import type { Page, Problem } from "./pages.ts"

const CONTEXTS = join(import.meta.dirname, "../../samples")
const TSC = join(import.meta.dirname, "../../node_modules/.bin/tsc")
const LANGS: Record<string, string> = {
  ...{ ts: "ts", tsx: "tsx", typescript: "ts" },
  ...{ js: "js", mjs: "mjs", jsx: "jsx", javascript: "js" },
}
/** A block that starts with its own name is a whole file. */
const NAMED = /^\/\/ (\S+\.(?:[mc]?[jt]s|[jt]sx))$/
/** A block under `<!-- check page: toast -->` is a piece, with `toast` made up. */
const MARKED = /^check (page|server)(?::\s*(.+))?$/
const IMPORT =
  /^import\s[^;]*?\bfrom\s+["'][^"']+["'];?$|^import\s+["'][^"']+["'];?$/gm

export interface Sample {
  file: string
  line: number
  /** Where it goes in its project. */
  path: string
  code: string
  /** The lines before the first one of the page. */
  shift: number
  context?: string
  made: string[]
}

/** A piece runs inside a function, and its imports go out of it, above. */
function wrapped(code: string): Pick<Sample, "code" | "shift"> {
  const imports = code.match(IMPORT) ?? []
  const body = code.replace(IMPORT, (text) => text.replace(/[^\n]/g, ""))
  const head = [
    ...imports.flatMap((text) => text.replaceAll("\n", " ")),
    "export async function sample() {",
  ]
  return { code: `${head.join("\n")}\n${body}}\n`, shift: head.length }
}

/** The blocks of code of a page: the ones to check, and the ones that nobody marked. */
export function samplesOf({ file, fences }: Page) {
  const samples: Sample[] = []
  const unmarked: number[] = []
  for (const { line, lang, code, mark } of fences) {
    const ext = LANGS[lang]
    if (!ext) continue
    const [, path] = NAMED.exec(code.split("\n", 1)[0] ?? "") ?? []
    const [, context, names = ""] = MARKED.exec(mark ?? "") ?? []
    if (path) samples.push({ file, line, path, code, shift: 0, made: [] })
    else if (context)
      samples.push({
        ...{ file, line, context, path: `piece-${line}.${ext}` },
        ...wrapped(code),
        made: names.split(/[\s,]+/).filter(Boolean),
      })
    else unmarked.push(line)
  }
  return { samples, unmarked }
}

/** Two versions of one file cannot live together: each one starts a project. */
function projectsOf(samples: Sample[]): Sample[][] {
  const projects: Sample[][] = []
  for (const sample of samples) {
    const last = projects.at(-1)
    if (last && !last.some(({ path }) => path === sample.path))
      last.push(sample)
    else projects.push([sample])
  }
  return projects
}

/** What a piece may use without an import: every public name of one side. */
function globalsFrom(names: Names, side: string): string {
  const seen = new Set<string>()
  const lines = Object.entries(names)
    .filter(([entry]) => entry.startsWith(`@netunolabs/relay-${side}`))
    .flatMap(([entry, all]) =>
      Object.entries(all).map(([name, kind]) => ({ entry, name, kind })),
    )
    .filter(({ name, kind }) => {
      const isNew = kind === "value" && !seen.has(name)
      seen.add(name)
      return isNew
    })
    .map(
      ({ entry, name }) => `const ${name}: typeof import("${entry}").${name}`,
    )
  return `export {}\ndeclare global {\n  ${lines.join("\n  ")}\n}\n`
}

const OPTIONS = {
  ...{ target: "ES2024", module: "esnext", moduleResolution: "bundler" },
  ...{ lib: ["ES2024", "dom", "dom.iterable"], types: ["node"] },
  ...{ jsx: "react-jsx", noEmit: true, skipLibCheck: true },
  ...{ allowImportingTsExtensions: true, resolveJsonModule: true },
}

/** Pieces with a different context need a project each: the same global has two types. */
function write(root: string, samples: Sample[], names: Names, isJs: boolean) {
  mkdirSync(root, { recursive: true })
  for (const { path, code } of samples) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), code)
  }
  const made = [...new Set(samples.flatMap((sample) => sample.made))]
  const lines = made.map((name) => `declare const ${name}: any`)
  writeFileSync(join(root, "made.d.ts"), lines.join("\n"))
  const [context] = samples.flatMap((sample) => sample.context ?? [])
  if (context) {
    cpSync(join(CONTEXTS, `${context}.d.ts`), join(root, "context.d.ts"))
    const side = context === "page" ? "client" : "server"
    writeFileSync(join(root, "names.d.ts"), globalsFrom(names, side))
  }
  // A JavaScript sample has no types to be strict about, and a wrong name still shows.
  const js = { allowJs: true, checkJs: true, strict: false }
  // What a piece makes up is `any`, and so is what comes out of it.
  const ts = { strict: true, noImplicitAny: !context }
  const compilerOptions = { ...OPTIONS, ...(isJs ? js : ts) }
  const config = { compilerOptions, include: ["**/*"] }
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config))
}

// In JavaScript, nothing keeps the `type: "text"` that a generator yields from becoming a string.
const WIDENED = /^TS2322: .*=> AsyncGenerator</
const ERROR = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/

async function errorsIn(root: string, samples: Sample[]): Promise<Problem[]> {
  const args = ["-p", root, "--pretty", "false"]
  const { stdout } = await run(TSC, args, { cwd: root }).catch(
    (e) => e as { stdout: string },
  )
  return stdout.split("\n").flatMap((text) => {
    const [, path = "", at = "0", what = ""] = ERROR.exec(text) ?? []
    if (!what || WIDENED.test(what)) return []
    const sample = samples.find((one) => one.path === path)
    if (!sample) return [{ file: path, line: Number(at), what }]
    const line = sample.line + Math.max(0, Number(at) - sample.shift)
    return [{ file: sample.file, line, what }]
  })
}

/** The packages that a sample may import and the three do not declare, by who has them. */
const EXTRA: Record<string, string[]> = {
  server: ["express", "@types/express", "fastify", "pg", "@types/pg"],
  inspect: ["vite", "@vitejs/plugin-react"],
}

function linkExtra(app: string) {
  for (const [folder, names] of Object.entries(EXTRA))
    for (const name of names) {
      const from = join(RELAY, "packages", folder, "node_modules", name)
      const to = join(app, "node_modules", name)
      if (existsSync(to)) continue
      mkdirSync(dirname(to), { recursive: true })
      symlinkSync(from, to)
    }
}

const isJs = ({ path }: Sample) => /\.[mc]?jsx?$/.test(path)

/**
 * The projects of a page: the whole files alone, or the globals of a piece would hide a missing
 * import, and then with the pieces, which see their types.
 */
function groupsOf(samples: Sample[]): Sample[][] {
  const byLanguage = Object.groupBy(samples, (one) => (isJs(one) ? "js" : "ts"))
  return Object.values(byLanguage).flatMap((some = []) => {
    const files = some.filter(({ context }) => !context)
    const contexts = new Set(some.flatMap(({ context }) => context ?? []))
    return [
      ...projectsOf(files),
      ...[...contexts].flatMap((side) =>
        projectsOf(some.filter(({ context }) => !context || context === side)),
      ),
    ]
  })
}

/** The type errors of every marked sample, against the packages installed in this app. */
export async function badSamples(
  pages: Page[],
  app: string,
  names: Names,
): Promise<Problem[]> {
  linkExtra(app)
  const root = mkdtempSync(join(app, "samples-"))
  const groups = pages.flatMap((page) => groupsOf(samplesOf(page).samples))
  const found: Problem[] = []
  for (const [index, samples] of groups.entries()) {
    const at = join(root, `${index}`)
    write(at, samples, names, samples.some(isJs))
    for (const one of await errorsIn(at, samples))
      if (
        !found.some(({ file, line }) => file === one.file && line === one.line)
      )
        found.push(one)
  }
  return found
}
