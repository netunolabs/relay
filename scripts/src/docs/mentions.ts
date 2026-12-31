import type { Names } from "../names.ts"
import type { Page, Problem } from "./pages.ts"

/** The names of other projects that the pages may write in code. */
const FOREIGN = new Set([
  ...["Accept", "Authorization", "Content", "Origin", "Retry", "Upgrade"],
  ...["Array", "Buffer", "Date", "Error", "Infinity", "Map", "Math", "Number"],
  ...["JSON", "Promise", "Record", "Set", "String", "Uint8Array"],
  ...["AbortSignal", "AsyncIterable", "FormData", "Headers", "Request"],
  ...[
    "IndexedDB",
    "Response",
    "URL",
    "WebCrypto",
    "WebSocket",
    "BroadcastChannel",
  ],
  ...["Durable", "DurableObject", "Worker", "Workers", "Logs", "Edit", "Read"],
  ...["React", "StrictMode", "Suspense", "Tiptap", "ProseMirror", "Yjs"],
  ...["StarterKit", "EditorContent", "XmlElement", "XmlFragment", "XmlText"],
  ...["Express", "Fastify", "Postgres", "Chrome", "Docker", "Node", "Vite"],
  ...["useCallback", "useEffect", "useEditor", "useMemo", "useRef", "useState"],
  ...["convert_from"],
])

const SPAN = /(`+)(.+?)\1/g
const QUOTED = /"[^"]*"|'[^']*'/g
// A name glued to a `-`, a `/`, a `.ext` or an `@` belongs to a header, a path or a package.
const NAME = /(?<![\w$@/.-])[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?![\w$/-])/g
const COMMAND =
  /^(?:npx|npm|pnpm|just|git|relay|node|cd|curl|wrangler|terraform)\b/
const FILE =
  /\.(?:md|json|jsonc|ts|tsx|js|mjs|tf|toml|yml|yaml|sql|css|html|sh|webp|svg|com|dev|ai|test)$/

/** The pages about the inside of the repository, which may name what is not public. */
const INSIDE =
  /^(?:README|CONTRIBUTING|CLAUDE|RELEASING)\.md$|^packages\/(?:contract|inspect|worker)\//

/** A line that the terminal or the screen prints, and not code. */
const isProse = (span: string) => /^[^(){}=<]*[a-z][:,.]? +[a-z]/i.test(span)

const isType = (name: string) =>
  /^[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]+$/.test(name)
const isHook = (name: string) => /^use[A-Z]/.test(name)
/** camelCase, SNAKE_CASE and snake_case: what no plain word looks like. */
const isCode = (name: string) => /[a-z][A-Z]|_[a-zA-Z]/.test(name)

/** What a page calls by a name that neither `names.json` nor the code has. */
export function unknownNames(
  pages: Page[],
  names: Names,
  code: string,
): Problem[] {
  const open = new Set(Object.values(names).flatMap(Object.keys))
  const words = new Set(code.match(/[\w$]+/g))

  /** The first part is a name of ours. The rest are members, which only the code lists. */
  const flawOf = (path: string, isInside: boolean, shown: Set<string>) => {
    const [first = "", ...members] = path.split(".")
    // A component that a sample of the page makes up, or a value of an example.
    if (!isHook(first) && (shown.has(first) || first.startsWith("acme")))
      return null
    if (FOREIGN.has(first)) return null
    if (!open.has(first)) {
      const isPublic = isHook(first) || (isType(first) && !isInside)
      if (isPublic) return `${first} is not in scripts/names.json`
      if ((isType(first) || isCode(first)) && !words.has(first))
        return `the code has no ${first}`
    }
    const gone = members.find((name) => !words.has(name))
    return gone ? `the code has no ${gone}, of ${path}` : null
  }

  return pages.flatMap(({ file, lines, fences }) => {
    const shown = new Set(
      fences.flatMap(({ code }) => code.match(/\w+/g) ?? []),
    )
    return lines.flatMap((text, index) =>
      [...text.matchAll(SPAN)]
        .map(([, , span = ""]) => span)
        .filter((span) => ![COMMAND, FILE].some((form) => form.test(span)))
        .filter((span) => !isProse(span))
        .flatMap((span) => span.replace(QUOTED, "").match(NAME) ?? [])
        .flatMap((path) => {
          const what = flawOf(path, INSIDE.test(file), shown)
          return what ? [{ file, line: index + 1, what }] : []
        }),
    )
  })
}
