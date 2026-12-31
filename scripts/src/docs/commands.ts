import type { Page, Problem } from "./pages.ts"

/** What a command line can say: each command of the CLI with its flags, and the recipes of `just`. */
export interface Lines {
  commands: Map<string, Set<string>>
  recipes: Set<string>
}

const SPAN = /(`+)(.+?)\1/g
const SHELL = new Set(["sh", "bash", "shell", "console"])
const CLI =
  /(?:^|\s)(?:npx (?:--yes |-y )?@netunolabs\/relay(?:@\S+)?|relay)(?=\s|$)(.*)$/
const JUST = /(?:^|\s)just ([a-z][\w-]*)/

/** The help of the CLI, as a list: `--port <number>` under `start`. */
export const flagsIn = (help: string): Set<string> =>
  new Set([...help.matchAll(/^ {2}(--[\w-]+)/gm)].map(([, flag = ""]) => flag))

export const commandsIn = (help: string): string[] =>
  [...help.matchAll(/^ {2}([a-z]+) {2,}/gm)].map(([, name = ""]) => name)

/** What is wrong with one line of a terminal, or null. */
export function flawIn(line: string, { commands, recipes }: Lines) {
  // What comes after a pipe or a quote is another program, or its argument.
  const text = line.replace(/#.*$/, "").replace(/"[^"]*"|'[^']*'/g, "''")
  const [, recipe] = JUST.exec(text) ?? []
  if (recipe && !recipes.has(recipe)) return `just has no recipe ${recipe}`
  const [, rest] = CLI.exec(text.split(/\s*(?:\||&&|;|>)/)[0] ?? "") ?? []
  if (rest === undefined) return null
  const [name = "", ...args] = rest.trim().split(/\s+/)
  if (!/^[a-z]+$/.test(name)) return null
  const flags = commands.get(name)
  if (!flags) return `relay has no command ${name}`
  const strange = args
    .filter((arg) => arg.startsWith("--"))
    .map((arg) => arg.replace(/[=.,)].*$/, ""))
    .find((arg) => arg !== "--help" && !flags.has(arg))
  return strange ? `relay ${name} has no ${strange}` : null
}

/** The commands of the pages that would not run. */
export function wrongCommands(pages: Page[], lines: Lines): Problem[] {
  return pages.flatMap(({ file, lines: prose, fences }) => {
    const typed = fences
      .filter(({ lang }) => SHELL.has(lang))
      .flatMap(({ line, code }) =>
        code
          .split("\n")
          .map((text, index) => ({ line: line + index + 1, text })),
      )
    const quoted = prose.flatMap((text, index) =>
      [...text.matchAll(SPAN)]
        .map(([, , span = ""]) => ({ line: index + 1, text: span }))
        .filter(({ text }) => /^(?:npx|relay|just) /.test(text)),
    )
    const bare = typed.filter(({ text }) =>
      /\bnpx (?:-\S+ )*relay\b/.test(text),
    )
    return [
      ...bare.map(({ line }) => ({
        ...{ file, line },
        what: "`npx relay` runs somebody else's package: write npx @netunolabs/relay",
      })),
      ...[...typed, ...quoted].flatMap(({ line, text }) => {
        const what = flawIn(text, lines)
        return what ? [{ file, line, what }] : []
      }),
    ]
  })
}
