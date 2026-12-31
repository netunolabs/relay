import { type Block, DOC, kindOf } from "@netunolabs/relay-contract"
import { configOf } from "./config.ts"
import type { Env } from "./env.ts"

export interface Measure {
  outcome?: string | number
  /** How many: connections, delivered entries, kicked people. */
  count?: number
  /** How long it took, in ms. */
  ms?: number
  /** The age of the oldest entry the API has not confirmed yet, in ms. */
  age?: number
  /** The block it is about, if it is only one. */
  block?: Block
}

type Fields = Record<string, unknown>

const UPDATED = "Durable Object reset because its code was updated"

const told = new WeakMap<Env, Set<string>>()

/**
 * A `JSON.parse` error quotes the text it could not read: of that one, only the name goes to
 * the log.
 */
export const causeOf = (e: unknown): string =>
  e instanceof SyntaxError ? e.name : String(e)

/** What leaves the room. It never carries a ticket or what someone wrote. */
export class Telemetry {
  private readonly env: Env
  private readonly room: () => string

  constructor(env: Env, room: () => string) {
    this.env = env
    this.room = room
  }

  info(ev: string, fields: Fields = {}) {
    // biome-ignore lint/suspicious/noConsole: the console is the Worker's log
    console.info(this.line(ev, fields))
  }

  warn(ev: string, fields: Fields = {}) {
    console.warn(this.line(ev, fields))
  }

  error(ev: string, fields: Fields = {}) {
    console.error(this.line(ev, fields))
  }

  /**
   * An object that did not answer. Its restart during a deploy passes on its own, and is not an
   * error.
   */
  unanswered(ev: string, e: unknown, fields: Fields = {}) {
    const error = causeOf(e)
    const level = error.includes(UPDATED) ? "warn" : "error"
    this[level](ev, { ...fields, error })
  }

  /** This variable is missing or invalid. Only the first time: every refusal would repeat it. */
  misconfigured(name: string) {
    const names = told.get(this.env) ?? new Set()
    told.set(this.env, names)
    if (names.has(name)) return
    names.add(name)
    this.error("misconfigured", { name })
  }

  private line(ev: string, fields: Fields): string {
    const { version } = configOf(this.env)
    return JSON.stringify({ ev, room: this.room(), version, ...fields })
  }

  // The column order is the contract with the CLI's `queries.ts`. The index decides what sampling
  // keeps: by room, a rare event would get lost among the others.
  measure(ev: string, measured: Measure) {
    const { outcome = "", count = 0, ms = 0, age = 0, block } = measured
    const room = this.room()
    const kind = block ? (block === DOC ? DOC : "conversation") : ""
    const { version, debug } = configOf(this.env)
    this.env.METRICS?.writeDataPoint({
      indexes: [ev],
      blobs: [room, kindOf(room), version, String(outcome), kind],
      doubles: [count, ms, age],
    })
    if (debug)
      this.info("measure", { of: ev, outcome, count, ms, age, block: kind })
  }
}
