import { isAgent, isPerson, isRoom } from "@netunolabs/relay-contract"
import type { ApiRoute, ChaosAsk, LineTarget } from "../inspect/protocol.ts"
import { misuse } from "../problem.ts"

type Fields = Record<string, unknown>

const SECOND = 1_000
const DAY = 86_400 * SECOND
/** Any longer, and the request's signature expires before it arrives. */
const MAX_SLOW = 50 * SECOND
/** Any longer, and the tab's TCP connection or the room would give up first. */
const MAX_DELAY = 30 * SECOND
/** The room counts an alarm as late only 1 s after its time. */
const LATE = { least: SECOND, most: 600 * SECOND, usual: 10 * SECOND }

export const ACTIONS = [
  ...(["hibernate", "crash", "cool", "deploy", "alarm"] as const),
  ...(["cut", "freeze", "latency", "api", "clear"] as const),
]
const ROUTES = ["state", "sync", "snapshot", "turn", "*"] as const
const ALARMS = ["lose", "delay", "hurry"] as const
const BREAKS = ["status", "slow", "lost"] as const

const isOneOf = <T extends string>(all: readonly T[], v: unknown): v is T =>
  all.some((one) => one === v)

function oneOf<T extends string>(all: readonly T[], v: unknown, what: string) {
  if (isOneOf(all, v)) return v
  const said = v === undefined ? "" : `, not "${v}"`
  throw misuse(`${what} must be one of ${all.join(", ")}${said}`)
}

export const saidOf = (ms: number): string => {
  if (ms < SECOND) return `${ms} ms`
  const seconds = Math.round(ms / 100) / 10
  if (seconds < 120) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}

/** The time someone asked for. One that rounds to a limit is said in ms. */
function askedOf(v: unknown, limits: unknown[]): string {
  if (typeof v !== "number") return `"${v}"`
  const said = saidOf(v)
  return limits.includes(said) ? `${v} ms` : said
}

/** An integer between the two, or undefined if nobody gave one. */
function numberIn(
  v: unknown,
  what: string,
  { least = 1, most = DAY, unit = "ms" },
): number | undefined {
  if (v === undefined) return undefined
  if (Number.isInteger(v) && Number(v) >= least && Number(v) <= most)
    return Number(v)
  const isTime = unit === "ms"
  const limits = isTime ? [saidOf(least), saidOf(most)] : [least, most]
  const asked = isTime ? askedOf(v, limits) : `"${v}"`
  throw misuse(`${what} must be from ${limits.join(" to ")}, not ${asked}`)
}

const termOf = ({ for: term }: Fields) => {
  const ms = numberIn(term, "the time limit", { most: DAY })
  return ms === undefined ? {} : { for: ms }
}

function roomOf({ room }: Fields): string {
  if (room === undefined || room === "")
    throw misuse("missing room: say which one")
  if (!isRoom(room)) throw misuse(`"${room}" is not a room name`)
  return room
}

/** `ana` means `user:ana`. */
function personOf(person: unknown): string {
  const full = `${person}`.includes(":") ? person : `user:${person}`
  if (isPerson(full) || isAgent(full)) return full
  throw misuse(`"${person}" is not a person: use an id like user:ana`)
}

function targetOf({ line, room, person }: Fields): LineTarget {
  if (line !== undefined && !/^c\d+$/.test(`${line}`))
    throw misuse(`"${line}" is not a connection: they have names like c1`)
  return {
    ...(line === undefined ? {} : { line: `${line}` }),
    ...(room === undefined ? {} : { room: roomOf({ room }) }),
    ...(person === undefined ? {} : { person: personOf(person) }),
  }
}

function alarmOf(asked: Fields): ChaosAsk {
  const how = oneOf(ALARMS, asked.how, "the alarm action")
  const room = roomOf(asked)
  if (how !== "delay") return { do: "alarm", room, how }
  const { least, most, usual } = LATE
  const ms = numberIn(asked.ms, "the alarm delay", { least, most })
  return { do: "alarm", room, how, ms: ms ?? usual }
}

function latencyOf(asked: Fields): ChaosAsk {
  const ms = numberIn(asked.ms, "the latency", { most: MAX_DELAY })
  if (ms === undefined) throw misuse("missing delay: say how long")
  const range = { least: 0, most: MAX_DELAY }
  const jitter = numberIn(asked.jitter, "the jitter", range) ?? 0
  return { do: "latency", ms, jitter, ...targetOf(asked) }
}

function apiOf(asked: Fields): ChaosAsk {
  const route: ApiRoute = oneOf(ROUTES, asked.route ?? "*", "the route")
  const how = oneOf(BREAKS, asked.how, "the API fault")
  const range = { most: 1_000_000, unit: "times" }
  const times = numberIn(asked.times, "the number of times", range)
  const same = { do: "api", route, ...(times ? { times } : {}) } as const
  if (how === "lost") return { ...same, how }
  if (how === "slow") {
    const ms = numberIn(asked.ms, "the delay", { most: MAX_SLOW })
    if (ms === undefined) throw misuse("missing delay: say how long")
    return { ...same, how, ms }
  }
  const status = numberIn(asked.status, "the status", {
    ...{ least: 400, most: 599, unit: "" },
  })
  return { ...same, how, status: status ?? 503 }
}

function actionOf(asked: Fields): ChaosAsk {
  const name = oneOf(ACTIONS, asked.do, "the action")
  switch (name) {
    case "hibernate":
    case "crash":
    case "cool":
      return { do: name, room: roomOf(asked) }
    case "deploy":
      return { do: name, immediate: asked.immediate === true }
    case "alarm":
      return alarmOf(asked)
    case "cut":
    case "freeze":
      return { do: name, ...targetOf(asked) }
    case "latency":
      return latencyOf(asked)
    case "api":
      return apiOf(asked)
    case "clear":
      return typeof asked.fault === "string"
        ? { do: name, fault: asked.fault }
        : { do: name }
  }
}

/** Checks a request from outside, or throws saying what is wrong with it. */
export const askOf = (asked: Fields): ChaosAsk => ({
  ...actionOf(asked),
  ...termOf(asked),
})
