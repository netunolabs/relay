import { setTimeout as sleep } from "node:timers/promises"
import type { Room } from "@netunolabs/relay-client"
import { closeOf } from "@netunolabs/relay-contract"
import type { TicketKey } from "@netunolabs/relay-server"
import {
  Guest,
  grantFor,
  knock,
} from "../../../packages/cli/src/cloud/smoke/guest.ts"
import type { Backstage } from "../backstage.ts"
import { type Publish, startSwap } from "../key-swap.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { infoOf, type Rig, within } from "./rig.ts"
import { newRoom } from "./tab.ts"

/** A connection that this machine opened: whose, with which key, and how it ended. */
interface Wire {
  person: string
  kid: string
  end?: { code: number; reason: string }
}

// A sleeping room only learns about a retired key on its next sweep, every minute.
const SWEPT_MS = 75_000
const TOO_OLD = "too old"

const jsonOf = (part = "") =>
  JSON.parse(Buffer.from(part, "base64url").toString())

/** Notes the connections from here on. The client does not tell the reason written in the close. */
function tap() {
  const Real = globalThis.WebSocket
  const wires: Wire[] = []
  globalThis.WebSocket = class extends Real {
    constructor(...ask: ConstructorParameters<typeof Real>) {
      super(...ask)
      const [head, claims] = String(ask[1]?.[1]).split(".", 2).map(jsonOf)
      const wire: Wire = { person: claims.sub, kid: head.kid }
      wires.push(wire)
      this.addEventListener("close", ({ code, reason }) => {
        wire.end = { code, reason }
      })
    }
  }
  const restore = () => {
    globalThis.WebSocket = Real
  }
  return { wires, restore }
}

/** People who enter with tickets signed here, each with the key they hold. */
class Crowd {
  private readonly url: string
  private readonly wires: Wire[]
  private readonly keys = new Map<string, TicketKey>()
  private readonly inside: { guest: Guest; room: string }[] = []
  private talk: NodeJS.Timeout | undefined

  constructor(url: string, wires: Wire[]) {
    this.url = url
    this.wires = wires
  }

  hand(name: string, key: TicketKey) {
    this.keys.set(name, key)
  }

  async enter(name: string, room: string, key: TicketKey) {
    this.hand(name, key)
    const guest = new Guest(name, () => {
      const now = this.keys.get(name) ?? key
      return this.grant(name, room, now)
    })
    this.inside.push({ guest, room })
    return guest.join(room)
  }

  /** Someone who never stays still: their room does not fall asleep. */
  keepAwake(room: Room) {
    let at = 0
    this.talk = setInterval(() => room.share({ at: at++ }), 1_000)
  }

  async knock(room: string, key: TicketKey) {
    const { ticket } = await this.grant("curious", room, key)
    return knock(this.url, room, ticket)
  }

  get names(): string[] {
    return this.inside.map(({ guest }) => guest.name)
  }

  /** Who is in now. */
  get here(): string[] {
    return this.inside
      .filter(
        ({ guest, room }) => guest.enter(room).get().status.phase === "live",
      )
      .map(({ guest }) => guest.name)
  }

  /** The connections of these people that are still open. */
  open(names: string[]): Wire[] {
    return this.of(names).filter(({ end }) => !end)
  }

  /** Why the connections of these people closed, apart from the usual renewal. */
  ends(names: string[]): { byKey: string[]; renewed: number; other: number } {
    const all = this.of(names).flatMap(({ end }) => end ?? [])
    const [renewed, rest] = [
      all.filter(({ reason }) => reason === TOO_OLD),
      all.filter(({ reason }) => reason !== TOO_OLD),
    ]
    const byKey = rest.filter(({ code }) => closeOf(code) === "bad_ticket")
    return {
      byKey: byKey.map(({ reason }) => reason),
      renewed: renewed.length,
      other: rest.length - byKey.length,
    }
  }

  leave() {
    clearInterval(this.talk)
    for (const { guest } of this.inside.splice(0)) guest.leave()
  }

  private of(names: string[]) {
    const people = names.map((name) => `user:${name}`)
    return this.wires.filter(({ person }) => people.includes(person))
  }

  private grant(name: string, room: string, key: TicketKey) {
    return grantFor({ url: this.url, key, secret: "nobody asks" }, room, name)
  }
}

type Swap = Awaited<ReturnType<typeof startSwap>>

/** The planned swap: nobody notices. */
async function planned(crowd: Crowd, step: Step, swap: Swap) {
  const { old, fresh } = swap
  const [busy, quiet] = [newRoom(), newRoom()]

  await step("three people are in, through the old key", async () => {
    crowd.keepAwake(await crowd.enter("ana", busy, old.privateJwk))
    await crowd.enter("bia", busy, old.privateJwk)
    await crowd.enter("caio", quiet, old.privateJwk)
    const kids = crowd.open(crowd.names).map(({ kid }) => kid)
    same([...new Set(kids)], [old.publicJwk.kid], "everyone's key")
  })

  await step(
    "the new key goes in, and each person renews with it",
    async () => {
      await swap.publishFresh()
      await swap.roomsCatchUp()
      for (const name of crowd.names) crowd.hand(name, fresh.privateJwk)
      await swap.everyoneRenews()
      const isFresh = () => {
        const open = crowd.open(crowd.names)
        const all = open.every(({ kid }) => kid === fresh.publicJwk.kid)
        return all && crowd.here.length === crowd.names.length
      }
      await until(isFresh, "everyone in with the new key", { ms: 30_000 })
      const { byKey, renewed, other } = crowd.ends(crowd.names)
      same(byKey, [], "the drops because of the key")
      return `${renewed} renewals, and ${other} drops in the deploys`
    },
  )

  await step(
    "the old key goes out, and nobody drops because of it",
    async () => {
      await swap.retireOld()
      await swap.roomsCatchUp()
      const isHere = () => crowd.here.length === crowd.names.length
      await until(isHere, "everyone in", { ms: SWEPT_MS })
      const { byKey, other } = crowd.ends(crowd.names)
      same(byKey, [], "the drops because of the key")
      return `${other} drops in the deploys`
    },
  )

  await step(
    "the old key opens nothing now, and the new one does",
    async () => {
      for (const room of [busy, quiet]) {
        same(
          await crowd.knock(room, old.privateJwk),
          "bad_ticket",
          "the old key",
        )
        same(await crowd.knock(room, fresh.privateJwk), null, "the new key")
      }
    },
  )
}

/** A leaked key goes out at once, with everyone who entered through it. */
async function leaked(
  crowd: Crowd,
  step: Step,
  swap: Swap,
  { backstage, calmMs }: { backstage: Backstage; calmMs: number },
) {
  const { old, fresh } = swap
  const [busy, quiet] = [newRoom(), newRoom()]
  const intruders = ["intruder-1", "intruder-2"]

  await step("a key leaks, and two people enter through it", async () => {
    await crowd.enter("ana", busy, old.privateJwk)
    await crowd.enter("intruder-1", busy, old.privateJwk)
    await crowd.enter("intruder-2", quiet, old.privateJwk)
    await swap.publishFresh()
    await swap.roomsCatchUp()
    crowd.hand("ana", fresh.privateJwk)
  })

  await step("the key goes out, with whoever entered through it", async () => {
    await swap.dropLeaked()
    // The deploy only returns after a calm period, with the new version already live.
    const out = Date.now() - calmMs
    const isOut = () =>
      !crowd.open(crowd.names).some(({ kid }) => kid === old.publicJwk.kid)
    await until(isOut, "nobody in through that key", { ms: 2 * SWEPT_MS })
    const took = Date.now() - out
    await until(() => crowd.here.includes("ana"), "ana back with the new key")
    return within("at most, after the deploy, in ms", took, SWEPT_MS)
  })

  await step("whoever only has that key does not come back", async () => {
    // Long enough for the client to try once more.
    await sleep(3_000)
    same(crowd.here, ["ana"], "who is in")
    const { byKey } = crowd.ends(intruders)
    expect(byKey.length >= intruders.length, "nobody was refused by the key")
    for (const [room, count] of [
      [busy, 1],
      [quiet, 0],
    ] as const) {
      same(await crowd.knock(room, old.privateJwk), "bad_ticket", "the old key")
      const { connections } = await infoOf(backstage, room)
      same(connections, count, "the connections of the room")
    }
    return [...new Set(byKey)].join(", ")
  })
}

/** The swap of the ticket key with people inside, and then of a leaked key. */
export async function swap(
  backstage: Backstage,
  step: Step,
  { deploy, swap: { limits, pace, calmMs } }: Rig,
) {
  const usual = Object.fromEntries(Object.keys(limits).map((k) => [k, null]))
  const { wires, restore } = tap()
  const crowd = new Crowd(backstage.relayUrl, wires)
  const publish: Publish = (others, immediate) => deploy({ others, immediate })
  try {
    await deploy({ immediate: true, set: limits })
    await planned(crowd, step, await startSwap(publish, pace))
    crowd.leave()
    const now = {
      ...pace,
      immediate: true,
      rooms: Math.min(pace.rooms, 60_000),
    }
    const again = await startSwap(publish, now)
    await leaked(crowd, step, again, { backstage, calmMs })
  } finally {
    crowd.leave()
    restore()
    await deploy({ immediate: true, set: usual })
  }
}
