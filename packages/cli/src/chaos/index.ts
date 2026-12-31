import { ANSWER_MS } from "@netunolabs/relay-contract"
import { type Relay, RelayError } from "@netunolabs/relay-server"
import type {
  Chaos,
  ChaosAsk,
  ChaosDone,
  LineTarget,
} from "../inspect/protocol.ts"
import type { Engine } from "../local/engine.ts"
import type { Lines } from "../local/lines.ts"
import type { Outbound } from "../local/outbound.ts"
import { Problem } from "../problem.ts"
import { ActiveFaults } from "./active.ts"
import { askOf, saidOf } from "./ask.ts"
import { Breakages } from "./breakages.ts"
import { type Effect, Net } from "./net.ts"
import { again, plural, Rooms } from "./rooms.ts"

export { CATALOG, NOT_HERE, type Trouble, type TroubleText } from "./catalog.ts"

export interface ChaosParts {
  engine: Engine
  lines: Lines
  outbound: Outbound
  /** Talks to the door of this `start`, with the folder's secrets. */
  relay: Relay
}

type Of<Do extends ChaosAsk["do"]> = Extract<ChaosAsk, { do: Do }>

const placeOf = ({ line, room, person }: LineTarget): string => {
  const who = line ? `connection ${line}` : (person ?? "everyone")
  return room ? `${who} in ${room}` : who
}

const termOf = ({ for: ms }: ChaosAsk) =>
  ms === undefined ? ", until you clear it" : `, for ${saidOf(ms)}`

/** The faults of `relay chaos` and of the screen, in a running `start`. */
class Provoker implements Chaos {
  private readonly active = new ActiveFaults()
  private readonly parts: ChaosParts
  private readonly net: Net
  private readonly rooms: Rooms
  private readonly breakages: Breakages

  constructor(parts: ChaosParts) {
    this.parts = parts
    this.net = new Net(parts.lines)
    this.breakages = new Breakages(parts.outbound)
    this.rooms = new Rooms(parts, this.net)
  }

  async provoke(asked: Record<string, unknown>): Promise<ChaosDone> {
    const ask = askOf(asked)
    try {
      return { said: await this.act(ask), faults: this.faults() }
    } catch (e) {
      if (!(e instanceof RelayError)) throw e
      throw new Problem(`the relay did not answer: ${e.message}`)
    }
  }

  faults() {
    return this.active.all
  }

  changed(listener: () => void) {
    return this.active.changed(listener)
  }

  /** Clears everything. What still acts on a room stops, instead of finding the relay closed. */
  close() {
    this.active.clear()
  }

  private act(ask: ChaosAsk): string | Promise<string> {
    const { rooms } = this
    switch (ask.do) {
      case "hibernate":
      case "crash":
      case "cool":
        return this.repeat(ask, ask.room, () => rooms[ask.do](ask.room))
      case "deploy":
        return this.repeat(ask, undefined, () => rooms.deploy(ask.immediate))
      case "alarm":
        return ask.how === "hurry"
          ? this.repeat(ask, ask.room, () => rooms.hurry(ask.room))
          : this.skipAlarm(ask)
      case "cut":
        return this.cut(ask)
      case "freeze":
        return this.hold(
          ask,
          { is: "freeze" },
          `${placeOf(ask)}: nothing gets through`,
        )
      case "latency":
        return this.slow(ask)
      case "api":
        return this.breakCalls(ask)
      case "clear":
        return this.clear(ask)
    }
  }

  /** Acts now. With a time limit, acts again every second until it ends. */
  private async repeat(
    { do: name, for: ms }: ChaosAsk,
    room: string | undefined,
    work: () => Promise<string>,
  ): Promise<string> {
    const said = await work()
    if (ms === undefined) return said
    const about = { do: name, about: `${said}, and again every second` }
    this.active.add({ ...about, ...(room ? { room } : {}) }, ms, again(work))
    return `${said}, and again every second, for ${saidOf(ms)}`
  }

  private async skipAlarm(ask: Of<"alarm">): Promise<string> {
    const { room, how, ms: late = 0, for: term } = ask
    const { alarm, at } = await this.rooms.alarmOf(room)
    const what = how === "lose" ? "does not fire" : `fires ${saidOf(late)} late`
    const which = term === undefined ? "the next alarm" : "every alarm"
    const about = `${which} of ${room} ${what}`
    const gone = new AbortController()
    const id = this.active.add({ do: "alarm", room, about }, term, () =>
      gone.abort(),
    )
    const skip = async () => {
      do await alarm.skip(how === "lose" ? null : late, gone.signal)
      while (term !== undefined && !gone.signal.aborted)
    }
    skip()
      .catch((e) => gone.signal.aborted || console.error(e))
      .finally(() => this.active.end(id))
    const left = saidOf(Math.max(0, at - Date.now()))
    return `${about}. It is due in ${left}`
  }

  private async cut(ask: Of<"cut">): Promise<string> {
    await this.expect(ask)
    const { for: ms } = ask
    const target = ms === undefined ? ask : this.ownerOf(ask)
    const out = this.net.cut(target)
    if (!out && ms === undefined)
      throw new Problem(`${placeOf(ask)}: there is no open connection to cut`)
    const said = `${plural(out, "connection cut", "connections cut")}`
    if (ms === undefined) return said
    const lasting = { do: "cut", for: ms, ...target } as const
    await this.hold(lasting, { is: "cut" }, `${placeOf(target)}: no network`)
    return `${said}, and nobody comes back for ${saidOf(ms)}`
  }

  /** Whoever comes back uses another connection, and the door only knows whose it is. */
  private ownerOf({ line, room, person }: LineTarget): LineTarget {
    const owner = line === undefined ? null : this.parts.lines.find(line)
    if (owner?.room && owner.person)
      return { room: owner.room, person: owner.person }
    return { line, room, person }
  }

  private slow(ask: Of<"latency">): Promise<string> {
    const { ms, jitter = 0 } = ask
    const range = jitter ? `, give or take ${saidOf(jitter)}` : ""
    const said = `${placeOf(ask)}: ${saidOf(ms)} of delay in each direction${range}`
    return this.hold(ask, { is: "slow", delay: { ms, jitter } }, said)
  }

  /** Turns on a network fault, which also applies to whoever arrives while it lasts. */
  private async hold(
    ask: Of<"cut" | "freeze" | "latency">,
    effect: Effect,
    about: string,
  ): Promise<string> {
    await this.expect(ask)
    const { room, line: only } = ask
    const id = this.active.add(
      {
        ...{ do: ask.do, about },
        ...(room ? { room } : {}),
        ...(only ? { line: only } : {}),
      },
      ask.for,
      this.net.add(ask, effect),
    )
    if (only)
      this.parts.lines.find(only)?.watch({ closed: () => this.active.end(id) })
    const isEmpty = !this.net.aimed(ask).length
    const later = isEmpty ? ". Nobody now: it applies to whoever enters" : ""
    return `${about}${termOf(ask)}${later}`
  }

  /** A wrong name must not become a fault that does nothing. */
  private async expect({ line, room }: LineTarget) {
    if (room !== undefined) await this.rooms.find(room)
    if (line === undefined || this.parts.lines.find(line)) return
    const open = this.parts.lines.all.map(
      ({ id, person }) => `${id} (${person ?? "no ticket"})`,
    )
    const hint = open.length ? `Open now: ${open.join(", ")}` : "None is open"
    throw new Problem(`connection ${line} is not open. ${hint}`)
  }

  private breakCalls(ask: Of<"api">): string {
    const { route, how, status = 503, ms = 0, times, for: term } = ask
    const isAll = route === "*"
    const leg = this.parts.outbound.legFor(isAll ? "turn" : route)
    if (leg === "nobody")
      throw new Problem(
        isAll
          ? "this relay calls nobody: it has no API and no agent"
          : `in this mode the room does not call ${route}: embedded keeps the rooms inside the relay, and only turn goes out`,
      )
    const what = {
      status: `answers ${status}, without reaching the other end`,
      slow: `takes ${saidOf(ms)}`,
      lost: "arrives, and the answer is lost",
    }[how]
    const breakage = {
      status: { how: "status", status } as const,
      slow: { how: "slow", ms } as const,
      lost: { how: "lost" } as const,
    }[how]
    const about = `${isAll ? "every call" : route} ${what}`
    const id = this.active.add({ do: "api", about, route }, term, () => stop())
    const over = () => this.active.end(id)
    const stop = this.breakages.add(route, breakage, times, over)
    const often = times ? `, ${plural(times, "time", "times")}` : ""
    const until = times && term === undefined ? "" : termOf(ask)
    const isTooSlow =
      how === "slow" && ms >= ANSWER_MS && leg === "api" && route !== "turn"
    const which = isAll ? "state, sync and snapshot" : route
    const note = isTooSlow
      ? `. The room gives up on ${which} after ${saidOf(ANSWER_MS)}, and then the API never gets the request`
      : ""
    return `${about}${often}${until}${note}`
  }

  private clear({ fault }: Of<"clear">): string {
    const count = this.active.clear(fault)
    return count
      ? `${plural(count, "fault cleared", "faults cleared")}`
      : "no faults are on"
  }
}

export const openChaos = (parts: ChaosParts): Chaos & { close(): void } =>
  new Provoker(parts)
