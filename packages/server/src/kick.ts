import {
  isRoom,
  type Kick,
  type KickEverywhere,
  MAX_KICK_WHO,
} from "@netunolabs/relay-contract"
import { type Caller, DEADLINE_MS, isPassing, sleep } from "./caller.ts"
import { RelayError } from "./error.ts"

// A Worker waits for few answers at a time: many small calls end before a large one.
const KICK_ROOMS = 25
const KICKS_AT_ONCE = 10
const KICK_TRIES = 8

const lotsOf = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) =>
    all.slice(i * size, (i + 1) * size),
  )

/** Does them all, a few at a time: one that fails does not hold up the others. */
async function errorsOf<T>(
  all: readonly T[],
  work: (one: T) => Promise<RelayError | null>,
): Promise<RelayError[]> {
  const left = [...all]
  const errors: RelayError[] = []
  const next = async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const error = await work(one)
      if (error) errors.push(error)
    }
  }
  await Promise.all(Array.from({ length: KICKS_AT_ONCE }, next))
  return errors
}

// Always with the same time: another would reach whoever already came back.
async function sent(
  caller: Caller,
  kick: Kick | KickEverywhere,
  signal: AbortSignal | undefined,
): Promise<RelayError | null> {
  let left = kick
  for (let tries = 1; ; tries++) {
    try {
      await caller.once("kick", left, DEADLINE_MS, signal)
      return null
    } catch (e) {
      if (!(e instanceof RelayError)) throw e
      const { code, message, status, failed } = e
      // A call made without the rooms now has them, and goes on with them.
      const isListed = !left.rooms && failed.length > 0
      // Without the list, nobody knows which rooms were told: repeat them all.
      if (left.rooms && failed.length) left = { ...left, rooms: failed }
      const isOver = tries === KICK_TRIES || signal?.aborted
      if (isListed || !isPassing(e) || isOver)
        return new RelayError(code, message, {
          ...{ status, failed: left.rooms ?? failed, cause: e },
        })
      await sleep(100 * 2 ** tries, signal)
    }
  }
}

async function fromRooms(
  caller: Caller,
  kicks: Kick[],
  signal: AbortSignal | undefined,
): Promise<RelayError[]> {
  const lots = kicks.flatMap(({ who, rooms, at }) => {
    const some = lotsOf([...new Set(rooms)].filter(isRoom), KICK_ROOMS)
    return lotsOf([...new Set(who)], MAX_KICK_WHO).flatMap((who) =>
      some.map((rooms) => ({ who, rooms, at })),
    )
  })
  const errors = await errorsOf(lots, (lot) => sent(caller, lot, signal))
  // The relay would refuse the whole batch because of a single name.
  const failed = kicks.flatMap(({ rooms }) => rooms.filter((r) => !isRoom(r)))
  if (failed.length)
    errors.push(new RelayError("bad_request", "not a room name", { failed }))
  return errors
}

async function fromEverywhere(
  caller: Caller,
  { who, at, person }: KickEverywhere,
  signal: AbortSignal | undefined,
): Promise<RelayError[]> {
  const lots = lotsOf([...new Set(who)], MAX_KICK_WHO)
  const listed: Kick[] = []
  const errors = await errorsOf(lots, async (who) => {
    const error = await sent(caller, { who, at, person }, signal)
    if (!error?.failed.length) return error
    listed.push({ who, rooms: error.failed, at })
    return null
  })
  return [...errors, ...(await fromRooms(caller, listed, signal))]
}

export async function kickOut(
  caller: Caller,
  kick: Kick | KickEverywhere,
  signal?: AbortSignal,
): Promise<void> {
  const errors = kick.rooms
    ? await fromRooms(caller, [kick], signal)
    : await fromEverywhere(caller, kick, signal)
  const [cause] = errors
  if (!cause) return
  const { code, status, message } = cause
  // A batch without the list can have someone in any room: naming only the others' would hide it.
  const isKnown = errors.every(({ failed }) => failed.length)
  const all = isKnown ? errors.flatMap(({ failed }) => failed) : []
  const failed = [...new Set(all)]
  const missed = failed.length ? `, rooms missed: ${failed.length}` : ""
  throw new RelayError(code, `${message}${missed}`, {
    ...{ status, failed, cause },
  })
}
