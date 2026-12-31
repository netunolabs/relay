import { setTimeout as sleep } from "node:timers/promises"
import type { Conversation } from "@netunolabs/relay-client"
import { conversationBlock, DOC } from "@netunolabs/relay-contract"
import type { OpenDoc } from "../../../packages/cli/src/cloud/smoke/open-doc.ts"
import type { Backstage } from "../backstage.ts"
import { beat, judge } from "../measure.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { alike, delivered, inApi } from "./doc.ts"
import type { Rig } from "./rig.ts"
import { newRoom, reboot, Tab } from "./tab.ts"

const CHAT = "chat"
const BLOCKS = [DOC, conversationBlock(CHAT)]
// The longest wait of the room between two attempts, and a little for the one that works.
const RESUME_MS = 60_000 + 5_000
const PATIENCE = { ms: 90_000, every: 500 }

interface Info {
  blocks: Record<string, { seq: number; acked: number }>
}

/** Someone who writes in the doc and in the conversation until the signal, whatever happens. */
class Writer {
  readonly name: string
  readonly doc: OpenDoc
  readonly chat: Conversation
  readonly posts: (string | null)[] = []
  words = 0

  constructor(name: string, doc: OpenDoc, chat: Conversation) {
    this.name = name
    this.doc = doc
    this.chat = chat
  }

  async write(stop: AbortSignal, postEveryMs: number) {
    for (let postAt = 0; !stop.aborted; await beat()) {
      expect(this.doc.own.isEditable, `the editor of ${this.name} is locked`)
      this.doc.type(`<${this.name} ${this.words++}>`)
      if (Date.now() < postAt) continue
      postAt = Date.now() + postEveryMs
      this.posts.push(this.chat.post({ text: `${this.name} goes on` }))
    }
  }

  get lastWord(): string {
    return `<${this.name} ${this.words - 1}>`
  }

  /** Checks that everything this person wrote is there, in order and only once. */
  check(text: string, messages: readonly { id: string }[]) {
    const words = text.matchAll(new RegExp(`<${this.name} (\\d+)>`, "g"))
    const numbers = [...words].map(([, n]) => Number(n))
    same(numbers.length, this.words, `how many words of ${this.name}`)
    const isInOrder = numbers.every((n, i) => n === i)
    expect(isInOrder, `the words of ${this.name} are out of order`)
    const mine = messages.filter(({ id }) => this.posts.includes(id))
    same(idsOf(mine), this.posts, `the messages of ${this.name}`)
  }
}

const idsOf = (messages: readonly { id: string }[]) => messages.map((m) => m.id)

/** The API down for minutes, with people writing all the time and the room restarting midway. */
export async function outage(backstage: Backstage, step: Step, rig: Rig) {
  const { relay, store, faults } = backstage
  const downMs = rig.isFull ? 180_000 : 15_000
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const stop = new AbortController()
  const drops = () => [ana.drops(room), bia.drops(room)]
  const deliveries = async () => {
    const { blocks } = await relay.room(room).ask<Info>("info")
    return BLOCKS.map((block) => blocks[block] ?? { seq: 0, acked: 0 })
  }
  // The database gives the blocks in any order.
  const arrived = async () =>
    (await store.totals(room))
      .map(({ block, last, rows }) => `${block}: ${rows} rows up to ${last}`)
      .sort()
  const join = async (tab: Tab) =>
    new Writer(tab.name, await tab.write(room), await tab.open(room, CHAT))
  try {
    const [a, b] = await Promise.all([join(ana), join(bia)])
    a.chat.post({ text: "before the outage" })
    const isKept = async () =>
      (await deliveries()).every(({ seq, acked }) => seq && seq === acked)
    await until(isKept, "the first delivery", { every: 250 })
    const before = await arrived()
    const kept = await deliveries()

    await faults.set("*", { down: true })
    const writing = Promise.all(
      [a, b].map((w) => w.write(stop.signal, rig.isFull ? 12_000 : 1_500)),
    )
    // Whoever gets locked fails the step that waits for them, not the process.
    writing.catch(() => {})
    const meanwhile = (work: Promise<unknown>) => Promise.race([work, writing])

    await step("with the API down, both write and see each other", async () => {
      await meanwhile(sleep(downMs / 2))
      await Promise.all([a.doc.sees(b.lastWord), b.doc.sees(a.lastWord)])
      same(drops(), [[], []], "nobody dropped")
      return `${a.words + b.words} words in ${downMs / 2_000} s`
    })

    await step("the room restarts, and nobody stops writing", async () => {
      await reboot(backstage, room)
      await Promise.all([a.doc.is("offline"), b.doc.is("offline")])
      const { words } = a
      await meanwhile(sleep(downMs / 2))
      same(await arrived(), before, "what reached the API")
      return `${a.words - words} more words of ana, with no connection`
    })

    await step("the API comes back, and the delivery resumes", async () => {
      const back = performance.now()
      await faults.clear()
      const resumed = async (i: number) => {
        const ackedOf = (all: typeof kept) => all[i]?.acked ?? 0
        const isMoving = async () => ackedOf(await deliveries()) > ackedOf(kept)
        await until(isMoving, `${BLOCKS[i]} going out again`, PATIENCE)
        return performance.now() - back
      }
      const all = BLOCKS.map((_, i) => resumed(i))
      await meanwhile(Promise.all(all))
      stop.abort()
      await writing
      const what = "delivery resumed"
      const measures = [{ what, all: await Promise.all(all), most: RESUME_MS }]
      return judge({ measures, more: { downMs } }, rig)
    })

    await step(
      "everything reaches the database, in order and once",
      async () => {
        const docs = [a.doc, b.doc]
        await Promise.all(docs.map((doc) => doc.saved(60_000)))
        const isSent = () => [a, b].every((w) => !w.chat.get().outgoing.length)
        await until(isSent, "the messages sent", PATIENCE)
        await alike(docs)
        await delivered(backstage, room, PATIENCE.ms)
        const stored = () => store.messages(room, CHAT, undefined, 1_000)
        const count = 1 + a.posts.length + b.posts.length
        const isAll = async () => (await stored()).length === count
        await until(isAll, "the whole conversation in the API", PATIENCE)

        const [text, messages] = [await inApi(backstage, room), await stored()]
        expect(text === a.doc.text, "the doc in the API is different")
        for (const writer of [a, b]) writer.check(text, messages)
        for (const { chat } of [a, b])
          same(
            idsOf(chat.get().messages),
            idsOf(messages),
            "the conversation on the screen",
          )
        const gaps = (await store.totals(room)).filter((t) => t.rows !== t.last)
        same(gaps, [], "rows missing in the API")
        return `${a.words + b.words} words and ${count} messages`
      },
    )
  } finally {
    stop.abort()
    await faults.clear()
    ana.leave()
    bia.leave()
  }
}
