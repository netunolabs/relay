import { evictDurableObject } from "cloudflare:test"
import { fromBase64, type LogEntry } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { Log } from "../src/room/log.ts"
import {
  append,
  brokenIn,
  callEdit,
  DocPeer,
  docOf,
  editCall,
  editOn,
  limits,
  NEVER,
  onDisk,
  opensInOrder,
  pace,
  replay,
  within,
  Y,
} from "./doc-peer.ts"
import { Dice, honestEdit, xmlOf } from "./doc-wild.ts"
import {
  abort,
  env,
  expire,
  type FakeApi,
  infoOf,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

const STEPS = 250

/** New ones each time, as many as `SEEDS`. To repeat one that failed, `SEED=<number>`. */
const seeds = env.TEST_SEED
  ? [Number(env.TEST_SEED)]
  : Array.from({ length: Number(env.TEST_SEEDS) }, () =>
      Math.floor(Math.random() * 2 ** 31),
    )

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  for (const level of ["info", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** A tab that always comes back, with everything it has on the screen. */
class Tab {
  readonly past: DocPeer[] = []
  peer: DocPeer
  private isAway = false

  constructor(peer: DocPeer) {
    this.peer = peer
  }

  async up() {
    if (this.isUp) return
    this.isAway = false
    this.past.push(this.peer)
    this.peer = await this.peer.back().catch(() => this.peer)
  }

  leave() {
    this.isAway = true
    this.peer.leave()
  }

  get isUp(): boolean {
    return !this.isAway && this.peer.closed === null
  }
}

/** Each entry has one author, and only uses clientIDs that are already theirs. */
function strangersIn(log: LogEntry[]): string[] {
  const owners = new Map<number, string>()
  return log.flatMap(({ seq, kind, actor, binds, data }) => {
    if (kind !== "update") return []
    for (const client of binds ?? []) owners.set(client, actor)
    const { structs } = Y.decodeUpdate(fromBase64(data))
    return structs
      .filter((s) => owners.get(s.id.client) !== actor)
      .map((s) => `${seq} ${actor} ${s.id.client}`)
  })
}

const same = (a: Y.Doc, b: Y.Doc) =>
  Y.equalSnapshots(Y.snapshot(a), Y.snapshot(b)) && xmlOf(a) === xmlOf(b)

test.each(seeds)(
  "the room crashes all the time, and nothing that it said it saved was ever missing: %i",
  async (seed) => {
    const name = wiki()
    const dice = new Dice(seed)
    const first = await DocPeer.join(name)
    const tabs = [
      new Tab(first),
      // Another tab of Ana's: both know which clientIDs are hers.
      new Tab(await first.back()),
      new Tab(await DocPeer.join(name, "user:bia")),
      new Tab(await DocPeer.join(name, "user:caio")),
    ]
    // The agent repeats each edit with the same `op`, until the room accepts it.
    const calls = new Set<object>()
    let count = 0
    const insist = async () => {
      for (const call of [...calls]) {
        const fresh = { ...call, iat: Date.now() + 1 }
        const { status } = await callEdit(name, fresh)
        if (status === 200) calls.delete(call)
      }
    }
    /** The disk as it is now must have everything that any tab has already heard. */
    const check = async (after: string) => {
      const known = tabs.flatMap(({ past, peer }) =>
        [...past, peer].map((p) => ({ trusted: [...p.trusted] })),
      )
      const disk = await onDisk(name)
      const broken = known.flatMap((p) => brokenIn(disk, p))
      expect(broken, `after ${after}`).toEqual([])
    }
    const acts: [string, number, () => unknown][] = [
      ["write", 60, () => honestEdit(dice.pick(tabs).peer.doc, dice)],
      ["save", 4, () => dice.pick(tabs).peer.save()],
      ["back", 12, () => dice.pick(tabs).up()],
      [
        "slow",
        6,
        () => {
          dice.pick(tabs).peer.answersIn = dice.pick([0, 200])
        },
      ],
      ["leave", 2, () => dice.pick(tabs).leave()],
      ["pace", 6, () => pace(name, dice.pick([1, 20, 100, NEVER]))],
      [
        "api",
        3,
        () => {
          api.sync = dice.pick(["ok", "ok", "down", "drop-ack"])
        },
      ],
      [
        "agent",
        2,
        async () => {
          const update = editOn(await docOf(name), append("agent"))
          calls.add(editCall(update))
          count++
          await insist()
        },
      ],
      // From there until it crashes, the room takes a snapshot at each alarm and tells everyone the
      // sum.
      ["snapshots", 4, () => limits(name, { compactMs: 0 })],
      ["abort", 4, () => abort(name)],
      ["doze", 4, () => evictDurableObject(stubOf(name))],
      [
        "disk",
        2,
        () =>
          within(name, ({ log }) => {
            const append: Log["append"] = () => {
              Reflect.deleteProperty(log, "append")
              throw new Error("debug fault")
            }
            Object.assign(log, { append })
          }),
      ],
    ]
    const bag = acts.flatMap((act) => Array<typeof act>(act[1]).fill(act))
    for (let i = 0; i < STEPS; i++) {
      const [act, , run] = dice.pick(bag)
      await Promise.resolve(run()).catch(() => {})
      const isKill = ["abort", "doze", "disk"].includes(act)
      if (isKill || dice.chance(0.2)) await check(`${act} ${i}`)
      if (dice.chance(0.4)) await wait(dice.below(15))
    }

    api.sync = "ok"
    const agree = async () => {
      await Promise.all(tabs.map((t) => t.up()))
      await insist().catch(() => {})
      const room = await docOf(name)
      const isEven = ({ isUp, peer }: Tab) =>
        isUp && peer.isSaved && same(peer.doc, room)
      return !calls.size && tabs.every(isEven)
    }
    await until(agree, "everyone has the same page", 20_000)
    await check("the end")
    for (const { peer, past } of tabs)
      expect([...past, peer].map((p) => p.refused)).not.toContainEqual(
        expect.anything(),
      )
    const last = await docOf(name)
    await until(async () => {
      await expire(name)
      return (await infoOf(name)).blocks.doc?.pending === 0
    }, "delivered")
    const log = api.log(name)
    expect(log.map((e) => e.seq)).toEqual(log.map((_, i) => i + 1))
    expect(strangersIn(log)).toEqual([])
    const byAgent = log.filter((e) => e.actor === "agent:writer")
    expect(byAgent).toHaveLength(count)
    expect(opensInOrder(log)).toBe(true)
    expect(same(replay(log), last)).toBe(true)
  },
)
