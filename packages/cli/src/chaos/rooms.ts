import { setTimeout as sleep } from "node:timers/promises"
import { type Relay, RelayError } from "@netunolabs/relay-server"
import type { Engine } from "../local/engine.ts"
import type { Lines } from "../local/lines.ts"
import { Problem } from "../problem.ts"
import { RoomAlarm } from "./alarm.ts"
import { saidOf } from "./ask.ts"
import type { Net } from "./net.ts"

const COOL_MS = 10_000
const LOOK_MS = 100
const EVERY_MS = 1_000

export const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`

interface Parts {
  engine: Engine
  lines: Lines
  relay: Relay
}

/** Repeats every second. One failure does not stop the next ones. Returns how to stop. */
export function again(work: () => Promise<unknown>): () => void {
  let isOver = false
  const run = async () => {
    while (!isOver) {
      await sleep(EVERY_MS, undefined, { ref: false })
      if (!isOver) await work().catch(() => {})
    }
  }
  void run()
  return () => {
    isOver = true
  }
}

/** What is done to the rooms from outside. Each action returns what happened. */
export class Rooms {
  private readonly engine: Engine
  private readonly lines: Lines
  private readonly relay: Relay
  private readonly net: Net

  constructor({ engine, lines, relay }: Parts, net: Net) {
    this.engine = engine
    this.lines = lines
    this.relay = relay
    this.net = net
  }

  /** The id of the room, if it exists on this computer. */
  async find(room: string): Promise<string> {
    const id = await this.engine.idOf("Room", room)
    if (this.engine.idsOf("Room").includes(id)) return id
    const open = new Set(
      this.lines.all.toReversed().flatMap((line) => line.room ?? []),
    )
    const some = [...open].slice(0, 5).join(", ")
    const hint = some ? `. With people now: ${some}` : ""
    throw new Problem(`there is no room "${room}" on this computer${hint}`)
  }

  async hibernate(room: string): Promise<string> {
    const id = await this.find(room)
    const slept = await this.net.quiet({ room }, () =>
      this.engine.hibernate("Room", id),
    )
    if (slept === "asleep") return `${room} was not in memory`
    if (slept === "done") return `${room} hibernated, with its connections open`
    return `${room} is in the middle of a delivery or of an answer, and hibernates when it ends`
  }

  async crash(room: string): Promise<string> {
    await this.find(room)
    try {
      await this.relay.room(room).ask("abort")
    } catch (e) {
      // A room that crashed does not answer the request that crashed it.
      if (e instanceof RelayError && e.code === "unavailable")
        return `${room} crashed, and the people in it are coming back`
      throw e
    }
    throw new Problem(`${room} did not crash`)
  }

  async cool(room: string): Promise<string> {
    await this.find(room)
    const out = this.net.cut({ room })
    // Whoever comes back waits at the door: a room only goes cold when it is empty.
    const letIn = this.net.add({ room }, { is: "freeze" })
    try {
      await this.emptied(room)
    } finally {
      letIn()
    }
    const back = out
      ? `, and ${plural(out, "connection comes back", "connections come back")}`
      : ""
    return `${room} forgot its copy${back}. It loads again when someone enters`
  }

  async deploy(isImmediate: boolean): Promise<string> {
    if (isImmediate) {
      const out = this.lines.all.length
      await this.engine.restart()
      return `the relay restarted, and ${plural(out, "connection dropped", "connections dropped")}`
    }
    const { done, busy } = await this.net.quiet({}, () =>
      this.engine.hibernateAll(),
    )
    const rest = busy
      ? `, and ${plural(busy, "busy room sleeps", "busy rooms sleep")} when the work ends`
      : ""
    return `${plural(done, "room hibernated", "rooms hibernated")}${rest}`
  }

  /** The alarm of a room that has one scheduled, and its time. */
  async alarmOf(room: string): Promise<{ alarm: RoomAlarm; at: number }> {
    const alarm = new RoomAlarm(this.engine, await this.find(room), (work) =>
      this.net.quiet({ room }, work),
    )
    const { at } = alarm
    if (at === null)
      throw new Problem(
        `${room} has no alarm scheduled: there is nothing for it to do`,
      )
    if (at < Date.now() && !alarm.isScheduled)
      throw new Problem(
        `the alarm of ${room} is already lost: the room only schedules another one when someone talks to it`,
      )
    return { alarm, at }
  }

  async hurry(room: string): Promise<string> {
    const { alarm, at } = await this.alarmOf(room)
    const hurried = await alarm.hurry()
    if (hurried === "busy")
      throw new Problem(
        `${room} is in the middle of a delivery or of an answer, and the alarm keeps its time: try again when it ends`,
      )
    if (hurried === "changed")
      throw new Problem(`${room} changed its alarm midway: try again`)
    // It only fires when the room is back in memory, and the scheduler is what fires it.
    await this.relay.room(room).ask("info")
    return `the alarm of ${room} fired now, ${saidOf(Math.max(0, at - Date.now()))} early`
  }

  private async emptied(room: string): Promise<void> {
    const end = Date.now() + COOL_MS
    let refused = 0
    while (Date.now() < end) {
      const { expired, pending } = await this.relay
        .room(room)
        .ask<{ expired: boolean; pending: number }>("expire")
      if (expired) return
      // Each request is one more failed delivery, and the room waits longer after each one.
      if (pending && ++refused > 1)
        throw new Problem(
          `${room} did not cool down: ${plural(pending, "entry is not delivered yet", "entries are not delivered yet")}`,
        )
      await sleep(pending ? EVERY_MS : LOOK_MS)
    }
    throw new Problem(
      `${room} did not cool down: an agent is still answering in it`,
    )
  }
}
