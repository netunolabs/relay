import { setTimeout as sleep } from "node:timers/promises"
import type { Conversation } from "@netunolabs/relay-client"
import { textOf } from "../api/agent.ts"
import type { Backstage } from "../backstage.ts"
import { beat } from "../measure.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { alike, delivered, inApi } from "./doc.ts"
import { type Rig, within } from "./rig.ts"
import { newRoom, Tab } from "./tab.ts"

const BUCKET_MS = 10_000
/** A person has up to 3 answers at the same time, and a room, up to 10. */
const TEAMS = [3, 3, 2, 2].map((size, team) =>
  Array.from({ length: size }, (_, i) => `agent:team-${team}-${i}`),
)
const AGENTS = TEAMS.flat()
const LETTERS = "the wind turns, and the tide rises "

const answersIn = (chat: Conversation) =>
  chat.get().messages.filter(({ actor }) => AGENTS.includes(actor))

/** The last answers of the ten, which must have reached their end. */
function lastIn(chat: Conversation) {
  const last = answersIn(chat).slice(-AGENTS.length)
  for (const { actor, status } of last)
    same(status, "done", `the end of the answer of ${actor}`)
  return last
}

/** How many agents have said their first word, without the answers from before. */
const spokenIn = (chat: Conversation, before: number) => {
  const speaking = chat.get().answering.filter(({ parts }) => parts.length)
  const all = [...answersIn(chat).slice(before), ...speaking]
  return new Set(all.map((one) => ("agent" in one ? one.agent : one.actor)))
    .size
}

/** Ten agents in a room: the doc must not wait for them. */
export async function agents(
  backstage: Backstage,
  step: Step,
  { isFull, syncMs }: Rig,
) {
  const room = newRoom()
  const holdMs = isFull ? 20_000 : 6_000
  const askers = ["ana", "bia", "caio", "davi"].map(
    (name) => new Tab(backstage, name),
  )
  const writers = ["eva", "leo"].map((name) => new Tab(backstage, name))
  const tabs = [...askers, ...writers]

  // The API measures in buckets: what came before, in the same bucket, would count too.
  const newBucket = () => sleep(BUCKET_MS - (Date.now() % BUCKET_MS))

  /** Two people type for this long. The step passes if the worst character reached the database soon. */
  const type = async (ms: number) => {
    const from = Date.now()
    let typed = 0
    for (; Date.now() - from < ms; await beat())
      docs[typed % 2]?.type(LETTERS[typed++ % LETTERS.length] ?? "")
    await Promise.all(docs.map((doc) => doc.saved()))
    // Only after everything is delivered: a character that is held is not in the measure yet.
    await delivered(backstage, room, 60_000)
    const { lagMs } = await backstage.metrics(from, Date.now())
    expect(lagMs.doc.count > 0, "no entry of the doc arrived")
    const note = `${typed} characters in ${lagMs.doc.count} entries`
    return within(
      "from the character to the database, in ms",
      lagMs.doc.max,
      syncMs + 1_000,
      note,
    )
  }

  const ask = (text: string) =>
    TEAMS.map((to, i) => chats[i]?.post({ text, to }))

  const answered = async (count: number, ms: number) => {
    const all = () => chats.every((chat) => answersIn(chat).length === count)
    await until(all, `the ${count} answers on the four screens`, { ms })
  }

  const docs = await Promise.all(writers.map((tab) => tab.write(room)))
  const chats = await Promise.all(askers.map((tab) => tab.open(room)))
  const chat = chats[0] as Conversation
  try {
    /** Asks the ten while people type. Says how much longer than expected the last one took. */
    const waiting = async (text: string) => {
      if (isFull) await newBucket()
      const [before, asked] = [answersIn(chat).length, Date.now()]
      ask(text)
      const heard = async () => {
        const patience = { ms: 3 * holdMs }
        await until(() => spokenIn(chat, before), "the first word", patience)
        const firstMs = Date.now() - asked
        expect(firstMs >= holdMs, "nobody held the answers")
        const isAll = () => spokenIn(chat, before) === AGENTS.length
        await until(isAll, "the first word of all ten", patience)
        return Date.now() - asked - holdMs
      }
      const [measured, lastMs] = await Promise.all([type(holdMs), heard()])
      await answered(before + AGENTS.length, 30_000)
      lastIn(chat)
      return { measured, lastMs }
    }

    const holdS = holdMs / 1_000
    // Cloudflare waits for the headers of six requests at a time: the delivery must not queue there.
    const held = `the API holds ten answers for ${holdS} s, and the doc does not wait`
    await step(held, async () => {
      await backstage.faults.set("turn", { slowMs: holdMs })
      const { measured } = await waiting("hi")
      await backstage.faults.clear()
      return measured
    })

    let slowest = 0
    const quiet = `ten agents think in silence for ${holdS} s, and the doc does not wait`
    await step(quiet, async () => {
      const { measured, lastMs } = await waiting(`/late ${holdS}`)
      slowest = lastMs
      return measured
    })

    await step("and none of them waited behind another", async () => {
      const said = new Set(lastIn(chat).map(textOf))
      same([...said], [`You said: /late ${holdS}`], "what the ten said")
      return within("the last one to speak, in ms", slowest, holdMs / 2)
    })

    const talkS = isFull ? 20 : 5
    const slow = `the ten talk slowly for ${talkS} s, and the doc does not wait`
    await step(slow, async () => {
      if (isFull) await newBucket()
      ask(`/talk ${talkS}`)
      const measured = await type(talkS * 1_000)
      await answered(3 * AGENTS.length, 60_000)
      for (const message of lastIn(chat)) {
        const words = textOf(message).trim().split(" ")
        const whole = words.map((_, i) => `word-${i + 1}`)
        same(words, whole, `what ${message.actor} said`)
      }
      return measured
    })

    await step("nobody dropped, and the API has the whole doc", async () => {
      await alike(docs)
      await delivered(backstage, room)
      same(await inApi(backstage, room), docs[0]?.text, "the doc in the API")
      same(
        tabs.flatMap((tab) => tab.drops(room)),
        [],
        "the drops",
      )
    })
  } finally {
    for (const tab of tabs) tab.leave()
  }
}
