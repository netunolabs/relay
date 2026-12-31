import {
  TURN_QUIET_MS,
  type TurnLine,
  type TurnRequest,
} from "@netunolabs/relay-contract"
import { must, Refused, Skip } from "./api.ts"
import { batchOf, stopped } from "./fixtures.ts"
import { askOf, Listener } from "./listener.ts"
import type { Check, Rule, TurnCheck } from "./rule.ts"

const FIRST_MS = 2_000
const TOO_LATE = `the first line did not arrive in ${FIRST_MS / 1_000} s: send a \`ping\` before you call the agent`
const QUIET = `${TURN_QUIET_MS / 1_000} s with nothing, and the room ends the turn: send a \`ping\` before that`

function agentOf({ turn }: Check): TurnCheck {
  if (!turn) throw new Skip("missing `turn`, with the agent to call")
  return turn
}

async function requestOf(check: Check): Promise<TurnRequest> {
  const { conversation } = check
  const room = await check.room()
  return askOf(agentOf(check), { room, conversation }, Date.now())
}

/** A turn, with its first line already read. */
async function opened({ api }: Check, request: TurnRequest) {
  const listener = new Listener()
  const first = await listener.open(api, request, FIRST_MS, TOO_LATE)
  return { listener, first }
}

const isSpeech = (line: TurnLine) =>
  line.type === "text" || line.type === "data"
const isLast = (line: TurnLine) =>
  line.type === "finish" || line.type === "error"

const firstLine: Rule = {
  name: "turn-first-line",
  what: "The turn answers at once with a `ping`, before the agent speaks",
  async prove(check) {
    const { listener, first } = await opened(check, await requestOf(check))
    listener.hangUp()
    const type = first?.type ?? "nothing"
    // A mark also says that the API heard.
    const isSign = type === "ping" || type === "mark"
    must(isSign, `the first line was \`${type}\`, not a \`ping\``)
  },
}

/** The agent of the check is a test one: in the room, it would have an hour. */
const LONGEST_MS = 120_000
const LONGEST = `${LONGEST_MS / 60_000} min`

async function mustFinish(listener: Listener, first: TurnLine | null) {
  let line = first
  const limit = Date.now() + LONGEST_MS
  while (line && !isLast(line)) {
    must(Date.now() < limit, `after ${LONGEST}, the agent has not finished`)
    line = await listener.next(TURN_QUIET_MS, QUIET)
  }
  must(
    !!line,
    "the answer ended without a `finish`, and would stay interrupted",
  )
  if (line.type === "error")
    must(false, `the agent ended with the error \`${line.code}\``)
}

const ending: Rule = {
  name: "turn-end",
  what: "The answer ends with a `finish`, and nothing comes after it",
  async prove(check) {
    const { listener, first } = await opened(check, await requestOf(check))
    try {
      await mustFinish(listener, first)
      const more = await listener.next(
        TURN_QUIET_MS,
        "the answer does not close",
      )
      must(!more, `got a \`${more?.type}\` after the end`)
    } finally {
      listener.hangUp()
    }
  },
}

interface Heard {
  hasSpeech: boolean
  /** The last mark. */
  cursor: string | null
}

const MUTE = `after ${LONGEST}, the agent has not spoken`

/** Listens until it has heard enough, until the answer ends, or for as long as an agent may take. */
async function listened(
  listener: Listener,
  first: TurnLine | null,
  isEnough: (heard: Heard) => boolean,
  mute = MUTE,
): Promise<Heard & { isOver: boolean }> {
  const heard: Heard = { hasSpeech: false, cursor: null }
  const limit = Date.now() + LONGEST_MS
  let line = first
  while (line && !isLast(line)) {
    if (line.type === "mark") heard.cursor = line.cursor
    if (isSpeech(line)) heard.hasSpeech = true
    const isLate = Date.now() >= limit
    must(heard.hasSpeech || !isLate, mute)
    if (isLate || isEnough(heard)) return { ...heard, isOver: false }
    line = await listener.next(TURN_QUIET_MS, QUIET)
  }
  return { ...heard, isOver: true }
}

const isSpeaking = ({ hasSpeech }: Heard) => hasSpeech
const isResumable = (heard: Heard) => isSpeaking(heard) && heard.cursor !== null

const TOO_SHORT = "use one that takes longer"

/** The agent must start once in all that `work` does with this turn. */
async function mustStartOnce(
  check: Check,
  work: (request: TurnRequest) => Promise<void>,
) {
  const { starts } = agentOf(check)
  if (!starts)
    throw new Skip(
      "missing `starts`, which says how many times the agent has started",
    )
  const request = await requestOf(check)
  const before = await starts(request.turn)
  await work(request)
  const times = (await starts(request.turn)) - before
  must(times === 1, `the agent started ${times} times, not once`)
}

const LEFT_WAITING = `${LONGEST} later, the second request got only \`ping\`: give back the lines you kept, or refuse it with a code`

const again: Rule = {
  name: "turn-repeated",
  what: "The same request again does not start the agent a second time",
  prove: (check) =>
    mustStartOnce(check, async (request) => {
      const { listener, first } = await opened(check, request)
      await listened(listener, first, isSpeaking).finally(() =>
        listener.hangUp(),
      )
      const second = new Listener()
      try {
        const { api } = check
        const line = await second.open(api, request, TURN_QUIET_MS, QUIET)
        await listened(second, line, isSpeaking, LEFT_WAITING)
      } catch (e) {
        // To refuse the second one is right, and so is to go on with the first.
        if (!(e instanceof Refused)) throw e
      } finally {
        second.hangUp()
      }
    }),
}

/** How long the room waits for the answer to come back after a drop. */
const BACK_MS = 10_000
const NOT_BACK = `${BACK_MS / 1_000} s after the drop, nothing came`

const after: Rule = {
  name: "turn-after",
  what: "After a drop, the answer goes on from the last `mark`, and the agent does not start again",
  prove: (check) =>
    mustStartOnce(check, async (request) => {
      const { listener, first } = await opened(check, request)
      const { cursor, isOver } = await listened(
        listener,
        first,
        isResumable,
      ).finally(() => listener.hangUp())
      if (cursor === null)
        throw new Skip("the agent sends no `mark`: a drop ends its answer")
      if (isOver)
        throw new Skip(`the agent finished before the drop: ${TOO_SHORT}`)
      const second = new Listener()
      const rest = { ...request, after: cursor }
      try {
        const line = await second.open(check.api, rest, BACK_MS, NOT_BACK)
        await mustFinish(second, line)
      } finally {
        second.hangUp()
      }
    }),
}

const STOP_MS = 5_000
const POLL_MS = 100

// Without `sync`, the API learns of it only from the next request, or by asking the relay itself.
const UNASKED =
  "with `mark`, hanging up does not stop the agent, and in `embedded` nothing else tells the API"

const cut: Rule = {
  name: "turn-cut",
  what: "When someone says to stop, the agent stops working",
  async prove(check) {
    const { api, mode, chat } = check
    const { isWorking, agent, by } = agentOf(check)
    if (!isWorking)
      throw new Skip(
        "missing `isWorking`, which says whether the agent is still working",
      )
    const request = await requestOf(check)
    const { turn, room } = request
    const { listener, first } = await opened(check, request)
    const { cursor, isBusy } = await listened(listener, first, isSpeaking)
      .then(async ({ cursor, isOver }) => ({
        cursor,
        isBusy: !isOver && (await isWorking(turn)),
      }))
      .finally(() => listener.hangUp())
    if (!isBusy)
      throw new Skip(`the agent finished before the cut: ${TOO_SHORT}`)
    const hasMark = cursor !== null
    // With a mark, hanging up is only a drop. What says to stop is the message of this turn.
    if (hasMark && mode === "api")
      await api.store(batchOf(room, chat, [stopped(turn, agent, by)]))
    const limit = Date.now() + STOP_MS
    while (await isWorking(turn)) {
      if (Date.now() < limit)
        await new Promise((next) => setTimeout(next, POLL_MS))
      else if (hasMark && mode === "embedded") throw new Skip(UNASKED)
      else must(false, `${STOP_MS / 1_000} s later, it is still working`)
    }
  },
}

export const turnRules = { firstLine, ending, again, after, cut }
