import {
  type Block,
  type BlockState,
  DOC,
  isPast,
  type LogEntry,
  type SyncAnswer,
} from "@netunolabs/relay-contract"
import { described, isDeleted, must, mustBe, routes, Skip } from "./api.ts"
import {
  batchOf,
  clientOf,
  drawing,
  entriesOf,
  idOf,
  realEdits,
} from "./fixtures.ts"
import { type Check, needDoc, type Rule } from "./rule.ts"

/** The rule, in a new room for each block that the API keeps. */
const inEach =
  (prove: (check: Check, room: string, block: Block) => Promise<void>) =>
  async (check: Check) => {
    for (const block of check.blocks)
      await prove(check, await check.room(), block)
  }

/** The entries, with only what is in the contract. */
const linesOf = (entries: LogEntry[]) =>
  entries.map(({ seq, kind, actor, by, at, binds, data }) => ({
    ...{ seq, kind, actor, by, at, binds, data },
  }))

const clientsOf = (entries: LogEntry[]) =>
  entries.flatMap(({ binds, actor }) =>
    (binds ?? []).map((client): [number, string] => [client, actor]),
  )

const bySeq = ([a]: [number, string], [b]: [number, string]) => a - b

/** The block comes back with these entries, and only these. */
async function mustHold(
  { api }: Check,
  room: string,
  block: Block,
  entries: LogEntry[],
): Promise<BlockState> {
  const state = await api.state(room, block)
  const which = `of \`${block}\``
  mustBe(state.last, entries.at(-1)?.seq ?? 0, `the \`last\` ${which}`)
  mustBe(linesOf(state.entries), linesOf(entries), `the entries ${which}`)
  const clients = state.clients.toSorted(bySeq)
  mustBe(
    clients,
    clientsOf(entries).toSorted(bySeq),
    `the \`clients\` ${which}`,
  )
  return state
}

const stored: Rule = {
  name: "stored",
  what: "A stored batch comes back the same, and each block counts its own entries",
  async prove(check) {
    const { api, since, cast, chat, blocks } = check
    const room = await check.room()
    const doc = blocks.includes(DOC) ? realEdits(since, cast) : []
    const said = entriesOf(check, chat, 1, 2)
    if (doc.length) await api.store(batchOf(room, DOC, doc.slice(0, 3)))
    await api.store(batchOf(room, chat, said))
    if (doc.length) await api.store(batchOf(room, DOC, doc.slice(3)))
    if (doc.length) await mustHold(check, room, DOC, doc)
    await mustHold(check, room, chat, said)
  },
}

const repeated: Rule = {
  name: "repeated",
  what: "A repeated batch, whole or in part, is `stored` and is not saved again",
  prove: inEach(async (check, room, block) => {
    const { api } = check
    const all = entriesOf(check, block, 1, 8)
    const part = (from: number, to: number) =>
      batchOf(room, block, all.slice(from - 1, to))
    await api.store(part(1, 3))
    await api.store(part(1, 3))
    await api.store(part(2, 5))
    const old = await api.sync(part(1, 2))
    const what = `an earlier batch of \`${block}\`, sent again`
    mustBe(old, { outcome: "stored", last: 5 }, what)
    // A room that did not hear the answer sends again, and the API can still be on the first one.
    const twice = [api.store(part(6, 8)), api.store(part(6, 8))]
    for (const sent of await Promise.allSettled(twice))
      if (sent.status === "rejected") throw sent.reason
    await mustHold(check, room, block, all)
  }),
}

const gap: Rule = {
  name: "gap",
  what: "A batch that skips entries is `gap`, with the real `last`, and nothing is saved",
  prove: inEach(async (check, room, block) => {
    const { api } = check
    const some = (from: number, to: number) =>
      batchOf(room, block, entriesOf(check, block, from, to))
    const jump = async (from: number, last: number) => {
      const answer = await api.sync(some(from, 6))
      const what = `a batch of \`${block}\` that starts at ${from}, with ${last} stored`
      mustBe(answer, { outcome: "gap", last }, what)
    }
    await jump(2, 0)
    await api.store(some(1, 2))
    await jump(4, 2)
    await mustHold(check, room, block, some(1, 2).entries)
  }),
}

const diverged: Rule = {
  name: "diverged",
  what: "The same entry with another time or another author is `diverged`, and nothing changes",
  prove: inEach(async (check, room, block) => {
    const { api, since, cast } = check
    const some = (from: number, to: number) => entriesOf(check, block, from, to)
    await api.store(batchOf(room, block, some(1, 3)))
    const others: [string, Partial<LogEntry>][] = [
      ["another time", { at: since + 500 }],
      ["another author", { actor: cast.people[0] }],
    ]
    // The first entry of the batch can be right, and the difference come later.
    for (const [how, change] of others)
      for (const same of [[], some(2, 2)]) {
        const other = some(3, 3).map((line) => ({ ...line, ...change }))
        const lines = [...same, ...other, ...some(4, 5)]
        const answer = await api.sync(batchOf(room, block, lines))
        const want = { outcome: "diverged", last: 3 }
        mustBe(answer, want, `entry 3 of \`${block}\` with ${how}`)
      }
    await mustHold(check, room, block, some(1, 3))
  }),
}

function mustBeGone(answer: SyncAnswer | { outcome: "stored" }, what: string) {
  const isGone = answer.outcome === "gone" && isPast(answer.at)
  must(isGone, `${what} answered \`${answer.outcome}\`, not \`gone\``)
  // Without `room`, the room would delete only this block from its copy.
  const isWhole = answer.room === true
  must(isWhole, `${what} answered \`gone\` without \`room: true\``)
}

const gone: Rule = {
  name: "gone",
  what: "A deleted room is `gone` for a write, and 404 `not_found` for a read",
  async prove(check) {
    const { api, blocks, deleteRoom } = check
    if (!deleteRoom)
      throw new Skip("missing `deleteRoom`, which deletes a room")
    const room = await check.room()
    const [used, ...others] = blocks
    const some = (block: Block, from: number, to: number) =>
      batchOf(room, block, entriesOf(check, block, from, to))
    const hasDoc = blocks.includes(DOC)
    await api.store(some(used, 1, 2))
    if (hasDoc) await api.snapshot(drawing(room, 2))
    await deleteRoom(room)
    const late = await api.sync(some(used, 3, 3))
    mustBeGone(late, "a batch that arrived later")
    for (const block of others) {
      const other = await api.sync(some(block, 1, 1))
      mustBeGone(other, "a new conversation in the deleted room")
    }
    if (hasDoc) mustBeGone(await api.snapshot(drawing(room, 2)), "`snapshot`")
    for (const block of blocks) {
      const said = await api.ask(routes.state(room, block))
      const what = `the \`state\` of \`${block}\` answered ${described(said)}`
      must(isDeleted(said), `${what}, not 404 with \`{"code":"not_found"}\``)
    }
  },
}

/** A doc with the entries from 1 to `to`, and the snapshot up to `upto`. */
async function drawn(check: Check, to: number, upto: number) {
  needDoc(check)
  const { api } = check
  const room = await check.room()
  await api.store(batchOf(room, DOC, entriesOf(check, DOC, 1, to)))
  mustBe(await api.snapshot(drawing(room, upto)), STORED, "a new snapshot")
  return room
}

const STORED = { outcome: "stored" }

async function mustShow({ api }: Check, room: string, upto: number) {
  const { snapshot } = await api.state(room, DOC)
  const { data, editor } = drawing(room, upto)
  mustBe(snapshot, { upto, data, editor }, "the stored snapshot")
}

const snapshot: Rule = {
  name: "snapshot",
  what: "A snapshot comes back the same, with the entries that came after it",
  async prove(check) {
    const { api } = check
    const room = await drawn(check, 3, 2)
    await mustShow(check, room, 2)
    const { entries, last } = await api.state(room, DOC)
    const after = entries.filter(({ seq }) => seq > 2)
    const want = linesOf(entriesOf(check, DOC, 3, 3))
    mustBe(linesOf(after), want, "the entries after it")
    mustBe(last, 3, "the `last`")
  },
}

const ahead: Rule = {
  name: "snapshot-ahead",
  what: "A snapshot of entries that did not arrive is not 200, and is not stored",
  async prove(check) {
    needDoc(check)
    const { api } = check
    const room = await check.room()
    const edits = entriesOf(check, DOC, 1, 3)
    await api.store(batchOf(room, DOC, edits))
    const said = await api.ask(routes.snapshot(drawing(room, 5)))
    // With a 200, the room would throw away the entries that the API does not have yet.
    must(said.status !== 200, `\`snapshot\` answered ${described(said)}`)
    await mustHold(check, room, DOC, edits)
    const { snapshot } = await api.state(room, DOC)
    mustBe(snapshot, null, "the stored snapshot")
  },
}

const late: Rule = {
  name: "snapshot-late",
  what: "A late or repeated snapshot is `stored`, and the newest one stays",
  async prove(check) {
    const room = await drawn(check, 4, 3)
    const again = [
      drawing(room, 2),
      drawing(room, 3, { version: true }),
      drawing(room, 3, { version: true }),
    ]
    for (const call of again) {
      const answer = await check.api.snapshot(call)
      mustBe(answer, STORED, `the snapshot up to ${call.upto}, sent again`)
      await mustShow(check, room, 3)
    }
  },
}

const clients: Rule = {
  name: "clients",
  what: "The owner of each clientID comes back, also for entries before the snapshot",
  async prove(check) {
    const { api } = check
    const room = await drawn(check, 4, 3)
    const { clients } = await api.state(room, DOC)
    const want = clientsOf(entriesOf(check, DOC, 1, 4))
    mustBe(
      clients.toSorted(bySeq),
      want,
      `the \`clients\` up to ${clientOf(4)}`,
    )
  },
}

const DAY_MS = 86_400_000
const MANY = 60

const ids: Rule = {
  name: "ids",
  what: "Every message of the last 30 days comes back, in the entries or in `ids`",
  async prove(check) {
    const { api, chat } = check
    const room = await check.room()
    const ages = [400 * DAY_MS, 29 * DAY_MS]
    const all = entriesOf(check, chat, 1, MANY).map((line, i) => ({
      ...line,
      at: line.at - (ages[i] ?? 0),
    }))
    await api.store(batchOf(room, chat, all))
    const { entries, ids = [], last } = await api.state(room, chat)
    mustBe(last, MANY, "the `last`")
    const known = new Map(ids.map(([id, seq, actor]) => [seq, { id, actor }]))
    const seen = new Set(entries.map(({ seq }) => seq))
    for (const { seq, actor } of all.slice(1)) {
      const want = { id: idOf(seq), actor }
      if (!seen.has(seq)) mustBe(known.get(seq), want, `message ${seq}`)
    }
    // The room saves one row per id: a conversation that is years old would fill it.
    must(!known.has(1), "`ids` brings a message older than 30 days")
  },
}

export const storageRules = {
  ...{ stored, repeated, gap, diverged, gone },
  ...{ snapshot, ahead, late, clients, ids },
}
