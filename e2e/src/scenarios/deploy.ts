import { setTimeout as sleep } from "node:timers/promises"
import type { Room } from "@netunolabs/relay-client"
import type { Backstage } from "../backstage.ts"
import { Measured, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { type Info, infoOf, type Rig } from "./rig.ts"
import { newRoom, Tab } from "./tab.ts"
import { EVERYONE, settled, Typist, typing } from "./typist.ts"

const BACK_MS = 5_000
const LOOK_MS = 500

interface Birth {
  at: number
  version: string
}

/** Asks the room, until told to stop, when it started and in which version. */
async function birthsOf(ask: () => Promise<Info | null>, stop: AbortSignal) {
  const births = new Map<number, Birth>()
  for (; !stop.aborted; await sleep(LOOK_MS)) {
    const info = await ask().catch(() => null)
    if (info) births.set(info.bootedAt, { ...info, at: info.bootedAt })
  }
  return [...births.values()]
}

interface Lapse {
  at: number
  ms: number
}

/** Each time this person was without the room, and for how long. */
function lapsesOf(room: Room): Lapse[] {
  const lapses: Lapse[] = []
  let since = 0
  room.subscribe(() => {
    const isIn = room.get().status.phase === "live"
    if (isIn && since) lapses.push({ at: since, ms: Date.now() - since })
    if (isIn) since = 0
    else since ||= Date.now()
  })
  return lapses
}

/** Four people type without a pause, and the relay changes version twice under them. */
export async function deploy(
  backstage: Backstage,
  step: Step,
  { isFull, isLive, deploy }: Rig,
) {
  const room = newRoom()
  const tabs = EVERYONE.map((name) => new Tab(backstage, name))
  const stop = new AbortController()
  const isIn = (tab: Tab) => tab.enter(room).get().status.phase === "live"
  let shipping: Promise<unknown> = Promise.resolve()
  try {
    const people = await Promise.all(tabs.map((tab) => Typist.at(tab, room)))
    const known = tabs.map((tab) => lapsesOf(tab.enter(room)))
    const { all, meanwhile } = typing(people, stop.signal)

    /** Deploys, waits for the rooms to change, and says how long each person was without the room. */
    const under = async (immediate: boolean, settleMs: number) => {
      const began = Date.now()
      const looked = new AbortController()
      // Only with someone inside, and without a retry: the question must not be what wakes the room.
      const ask = async () =>
        tabs.some(isIn)
          ? backstage.relay.room(room).ask<Info>("info", {}, false)
          : null
      const watched = birthsOf(
        ask,
        AbortSignal.any([looked.signal, stop.signal]),
      )
      const shipped = deploy({ immediate })
      shipping = shipped
      const version = await meanwhile(shipped)
      await meanwhile(sleep(settleMs))
      const back = () => tabs.every(isIn)
      await meanwhile(until(back, "everyone back", { ms: 30_000 }))
      const { version: now } = await infoOf(backstage, room)
      looked.abort()
      const births = (await watched)
        .filter(({ at }) => at >= began)
        .map(({ at, version: born }) => {
          const which = born === version ? "new" : "old"
          return `${which} at ${Math.round((at - began) / 1_000)} s`
        })
      const lapses = known.map((some) => some.filter(({ at }) => at >= began))
      const drops = Math.max(...lapses.map((all) => all.length))
      const times = lapses.flat().map(({ ms }) => ms)
      const worst = Math.max(0, ...times)
      // In an immediate one, Cloudflare may restart the room again while the version spreads.
      const isFine = now === version && drops <= (isLive && immediate ? 2 : 1)
      // On this machine, the whole server stops too: the time away is the time it takes to start.
      const isLate = isLive && worst > BACK_MS
      // A failure here must not stop the count of the characters, at the end.
      return new Measured(
        isFine && !isLate ? "ok" : "failed",
        [
          `the room in the ${now === version ? "new version" : `old version, ${now}`}`,
          `up to ${drops} drops per person`,
          `away for ${times.join(", ") || 0} ms`,
          `the room started again: ${births.join(", ") || "no"}`,
        ].join(", "),
        { drops, times, births },
      )
    }

    await step("four people type in the same doc", async () => {
      await meanwhile(sleep(isFull ? 15_000 : 2_000))
      same(tabs.map(isIn), [true, true, true, true], "who is in the room")
    })

    // A room with people in it changes version within 5 min.
    await step("a regular deploy, with everyone typing", () =>
      under(false, isFull ? 360_000 : 2_000),
    )

    await step("an immediate deploy, with everyone typing", () =>
      under(true, isFull ? 60_000 : 2_000),
    )

    await step("no character was lost, and none went in twice", async () => {
      stop.abort()
      await all
      return `${await settled(backstage, room, people)} characters`
    })
  } finally {
    stop.abort()
    for (const tab of tabs) tab.leave()
    // Another deploy on top of this one would publish a mix of the two.
    await shipping.catch(() => {})
  }
}
