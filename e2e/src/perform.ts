import { setTimeout as sleep } from "node:timers/promises"
import {
  type How,
  lineOf,
  Measured,
  type Say,
  Skipped,
  type Step,
} from "./steps.ts"

/** How a step ended. For a failure, and for a skipped step, `note` is the reason. */
export interface Outcome {
  scenario: string
  step: string
  /** When it started, to find the same minute in the metrics. */
  at: string
  how: How
  ms: number
  note?: unknown
  numbers?: Measured["numbers"]
}

export type Work = (step: Step) => Promise<unknown>

const LABELS: Record<How, string> = {
  ok: "ok",
  failed: "FAILED",
  void: "VOID",
  skipped: "skipped",
}
const TRIES = 3
const REST_MS = 180_000

interface Options {
  restMs?: number
  /** Gets everything that has ended, after each step. */
  save?: (outcomes: Outcome[]) => void
}

/**
 * Runs them all, even after one fails: a step that fails only ends its own scenario. What is void
 * because of the network runs again, minutes later.
 */
export async function perform(
  all: [scenario: string, work: Work][],
  say: Say,
  { restMs = REST_MS, save }: Options = {},
): Promise<Outcome[]> {
  const outcomes: Outcome[] = []
  for (const [scenario, work] of all) {
    let [current, began] = ["prepare", Date.now()]
    const tell = (how: How, note: unknown, numbers?: Measured["numbers"]) => {
      const [at, ms] = [new Date(began).toISOString(), Date.now() - began]
      const more = numbers ? { numbers } : {}
      outcomes.push({ scenario, step: current, at, how, ms, note, ...more })
      save?.(outcomes)
      say(lineOf(LABELS[how], current, ms, note))
    }
    const step: Step = async (name, run) => {
      for (let tries = 1; ; tries++) {
        ;[current, began] = [name, Date.now()]
        const got = await run()
        if (got instanceof Measured) tell(got.how, got.note, got.numbers)
        else if (got instanceof Skipped) tell("skipped", got.why)
        else tell("ok", got)
        const isVoid = got instanceof Measured && got.how === "void"
        if (!isVoid || tries === TRIES) break
        await sleep(restMs)
      }
      ;[current, began] = [`after: ${name}`, Date.now()]
    }
    await work(step).catch((e: Error) => {
      tell("failed", e.message)
      console.error(e)
    })
  }
  return outcomes
}

/** The exit code of the process. 2 means nothing failed, but not everything was proven. */
export type Exit = 0 | 1 | 2

/** The one for many modes together: a failure weighs more than a run that did not prove everything. */
export const worstOf = (all: Exit[]): Exit =>
  all.includes(1) ? 1 : all.includes(2) ? 2 : 0

/** Says how many passed and were skipped, and what failed or was void. */
export function verdict(outcomes: Outcome[], say: Say): Exit {
  // A repeated step counts by its last result.
  const last = new Map(outcomes.map((o) => [`${o.scenario}, ${o.step}`, o.how]))
  const of = (how: How) => [...last].filter(([, was]) => was === how)
  const skipped = of("skipped").length
  say(`${of("ok").length} passed${skipped ? `, ${skipped} skipped` : ""}`)
  for (const [name] of of("failed")) say(`failed: ${name}`)
  for (const [name] of of("void")) say(`void, because of the network: ${name}`)
  if (of("failed").length) return 1
  return of("void").length ? 2 : 0
}
