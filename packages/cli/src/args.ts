import { parseArgs } from "node:util"
import { misuse } from "./problem.ts"

/** `value` is what the help shows after the name. */
export const text = (value: string, help: string) =>
  ({ type: "string", value, help }) as const

export const toggle = (help: string) => ({ type: "boolean", help }) as const

export type Flag =
  | { type: "string"; value: string; help: string }
  | { type: "boolean"; value?: undefined; help: string }

export type Flags = Record<string, Flag>

export type Values<F extends Flags> = {
  [K in keyof F]?: F[K]["type"] extends "boolean" ? boolean : string
}

export interface Args<F extends Flags> {
  values: Values<F>
  /** What came without a name. */
  rest: string[]
}

/** Reads the arguments of a command, or throws saying what is wrong with them. */
export function readArgs<F extends Flags>(
  args: string[],
  flags: F,
  { most = 0 } = {},
): Args<F> {
  const { values, positionals, tokens } = parseArgs({
    ...{ args, options: flags, strict: false, tokens: true },
    allowPositionals: true,
  })
  for (const token of tokens) {
    if (token.kind !== "option") continue
    const { name, rawName, value, inlineValue } = token
    const flag = Object.hasOwn(flags, name) ? flags[name] : undefined
    if (!flag) throw misuse(`unknown option ${rawName}`)
    if (flag.type === "boolean" && value !== undefined)
      throw misuse(`option ${rawName} takes no value`)
    // Without this, `--port --fast` would read `--fast` as the port.
    const isMissing = !value || (!inlineValue && value.startsWith("-"))
    if (flag.type === "string" && isMissing)
      throw misuse(`missing value for ${rawName}: ${rawName} ${flag.value}`)
  }
  const extra = positionals[most]
  if (extra !== undefined) throw misuse(`unexpected argument "${extra}"`)
  return { values: values as Values<F>, rest: positionals }
}

const rowsOf = (rows: [left: string, right: string][]): string[] => {
  const width = Math.max(...rows.map(([left]) => left.length))
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`)
}

export const helpOf = (about: string, usage: string, flags: Flags): string => {
  const rows = Object.entries(flags).map(
    ([name, { value, help }]): [string, string] => [
      `--${name}${value ? ` ${value}` : ""}`,
      help,
    ],
  )
  const options = rows.length ? ["", "Options:", ...rowsOf(rows)] : []
  return [about, "", `Usage: ${usage}`, ...options].join("\n")
}

export const listOf = (rows: [left: string, right: string][]): string =>
  rowsOf(rows).join("\n")
