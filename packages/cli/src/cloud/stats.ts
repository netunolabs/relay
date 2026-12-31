import { Console } from "node:console"
import {
  CloudflareError,
  cloudflareFrom,
  type Row,
} from "../inspect/cloud/cloudflare.ts"
import { logTotals, totals } from "../inspect/cloud/queries.ts"
import { Problem } from "../problem.ts"
import { configHere } from "./stats/here.ts"

const WAIT_MS = 300_000
const EVERY_MS = 10_000

const COLUMNS = {
  metrics: ["ev", "block", "outcome", "total", "p95_ms", "max_age_ms"],
  logs: ["level", "ev", "total"],
}
const NUMBERS = ["total", "p95_ms", "max_age_ms"]

type Name = keyof typeof COLUMNS
type Read = (ask: { minutes: number; version?: string }) => Promise<Row[]>

const say = (line: string) => process.stdout.write(`${line}\n`)

/** What can be read from the relay of this folder. The metrics, only if it keeps them. */
function sources(): [Name, Read][] {
  const { name: script, metrics: dataset } = configHere()
  const cloudflare = cloudflareFrom(process.env)
  const { account } = cloudflare
  const logs: Read = (ask) =>
    cloudflare.logs(logTotals({ account, script }, ask))
  if (!dataset) return [["logs", logs]]
  const metrics: Read = (ask) => cloudflare.metrics(totals(dataset, ask))
  return [
    ["metrics", metrics],
    ["logs", logs],
  ]
}

// To fail is like to come empty: the table of the metrics is only created on the first write.
const rowsOf = (reading: Promise<Row[]>): Promise<Row[] | Error> =>
  reading.catch((e: Error) => e)

/** A 64-bit integer arrives as text, and would show in quotes in the table. */
function withNumbers(row: Row): Row {
  const texts = NUMBERS.filter((name) => typeof row[name] === "string")
  const numbers = texts.map((name) => [name, Number(row[name])])
  return { ...row, ...Object.fromEntries(numbers) }
}

/** The metrics and the logs of the last minutes, added up. What cannot be read hides nothing else. */
export async function showStats(minutes: number): Promise<number> {
  const out = new Console(process.stdout)
  const all = sources()
  if (all.length < 2)
    say("Without `metrics` in netuno-relay.json, there are only the logs")
  let exit = 0
  for (const [name, read] of all) {
    const rows = await rowsOf(read({ minutes }))
    if (rows instanceof Error) {
      console.error(`${name}: ${rows.message}`)
      exit = 1
    } else if (rows.length) out.table(rows.map(withNumbers), COLUMNS[name])
    else say(`${name}: nothing in the last ${minutes} min`)
  }
  return exit
}

/** Waits for the metrics and the logs of this version. An alert on a log that never arrives never fires. */
export async function waitFor(
  version: string,
  minutes: number,
): Promise<number> {
  const missing = new Map(sources())
  const end = Date.now() + WAIT_MS
  while (true) {
    const absent: string[] = []
    for (const [name, read] of missing) {
      const rows = await rowsOf(read({ minutes, version }))
      if (rows instanceof CloudflareError && rows.isDenied) throw rows
      if (rows instanceof Error) absent.push(`${name} (${rows.message})`)
      else if (!rows.length) absent.push(name)
      else {
        missing.delete(name)
        say(`ok  ${name} of version ${version}`)
      }
    }
    if (!absent.length) return 0
    if (Date.now() > end)
      throw new Problem(
        `version ${version} did not show up in ${WAIT_MS / 60_000} min: ${absent.join(" and ")}`,
      )
    await new Promise((done) => setTimeout(done, EVERY_MS))
  }
}
