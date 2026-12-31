import { isObject } from "@netunolabs/relay-contract"
import { Recent } from "./recent.ts"

/** A line from the `console` of the Worker, or from `workerd` itself. */
export interface Line {
  level: string
  message: string
}

type Fields = Record<string, unknown>

const minutes = (ms: unknown) => `${Math.round(Number(ms) / 60_000)} min`

/** What is worth interrupting a person at work, said as a sentence. */
const SAID: Record<string, (fields: Fields) => string> = {
  "settings-ignored": ({ names }) =>
    `settings ignored, and the defaults apply: ${[names].flat().join(", ")}`,
  misconfigured: ({ name }) =>
    `nobody can enter: ${name} is missing or invalid`,
  "outbox-stopped": ({ room, block, detail }) =>
    `room ${room} stopped delivering ${block}: ${detail}`,
  "outbox-late": ({ room, block, age, reason }) =>
    `room ${room} has not delivered ${block} for ${minutes(age)}: ${reason}`,
  "turn-failed": ({ room, agent, reason }) =>
    `${agent} did not finish its answer in ${room}: ${reason}`,
}

function fieldsOf(message: string): Fields | null {
  try {
    const parsed: unknown = JSON.parse(message)
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** The output has already said, once, that the API does not answer or answers this. */
const isTold = ({ ev, error }: Fields) =>
  ev === "load-failed" &&
  /^Error: state (401|426|5\d\d|3\d\d: .+)$/.test(`${error}`)

/** The crash that `relay chaos` asked for arrives here as an action that did not answer. */
const isProvoked = ({ ev, action }: Fields) =>
  ev === "call-failed" && action === "abort"

/** What to say about a log line, or null: most of them only matter with `--verbose`. */
export function sayOf({ level, message }: Line): string | null {
  const fields = fieldsOf(message)
  if (!fields) return level === "error" ? message : null
  if (isTold(fields) || isProvoked(fields)) return null
  const { ev, room, version: _, ...rest } = fields
  const say = Object.hasOwn(SAID, String(ev)) ? SAID[String(ev)] : undefined
  if (say) return say(fields)
  if (level !== "error") return null
  return `error in room ${room}: ${ev} ${JSON.stringify(rest)}`
}

/** Tells the log as it comes, and what the room repeats on its own, once a minute. */
export function teller(): (line: Line) => string | null {
  const recent = new Recent()
  return (line) => {
    const said = sayOf(line)
    if (!said) return null
    // A turn that fails is a new question from someone, and not the room trying again.
    const isAsked = fieldsOf(line.message)?.ev === "turn-failed"
    return isAsked || recent.isNew(said) ? said : null
  }
}
