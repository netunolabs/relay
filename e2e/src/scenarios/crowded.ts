import { setTimeout as sleep } from "node:timers/promises"
import type { Conversation } from "@netunolabs/relay-client"
import { questionsOf } from "@netunolabs/relay-contract"
import { echoOf, textOf } from "../api/agent.ts"
import { editAsAgent, paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { alike, delivered, inApi } from "./doc.ts"
import { cool, newRoom, rebootSafely, Tab, wires } from "./tab.ts"

const WRITER = "agent:writer"
const ROUNDS = 12
const LINES = 5
const HALF = 1_450_000

const times = (text: string, part: string) => text.split(part).length - 1
const idsOf = (conversation: Conversation) =>
  conversation.get().messages.map((m) => m.id)

/**
 * The worst case of a single room: the doc at its limit, two conversations with an agent,
 * and the room and the connections dropping midway.
 */
export async function crowded(backstage: Backstage, step: Step) {
  const id = newRoom()
  const network = wires()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const tabs = [ana, bia]
  try {
    const open = async (tab: Tab) => {
      const [doc, chat, help] = await Promise.all([
        tab.write(id),
        tab.open(id, "chat"),
        tab.open(id, "help"),
      ])
      return { doc, chat, help }
    }
    const [a, b] = await Promise.all([open(ana), open(bia)])
    const sides = [a, b]

    await step("the doc grows to near its limit", async () => {
      for (const by of ["user:carla", "user:davi"])
        await editAsAgent(backstage, {
          ...{ room: id, agent: WRITER, name: "Writer", editor: 1, by },
          change: (body) => body.push([paragraph("a".repeat(HALF))]),
        })
      const got = () => sides.every(({ doc }) => doc.text.length > 2 * HALF)
      await until(got, "the doc on both screens", { ms: 20_000 })
      const push = () => paragraph("end ")
      await editAsAgent(backstage, {
        ...{ room: id, agent: WRITER, name: "Writer", editor: 1 },
        ...{ by: ana.person, change: (body) => body.push([push()]) },
      })
      await Promise.all(sides.map(({ doc }) => doc.sees("\nend ")))
    })

    const words: string[] = []
    const posts = { chat: [] as string[], help: [] as string[] }
    await step("everyone writes and asks, while the room crashes", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        for (let line = 0; line < LINES; line++) {
          for (const [i, { doc }] of sides.entries()) {
            const word = `<${i}.${round}.${line}>`
            doc.type(word)
            words.push(word)
          }
          await sleep(30)
        }
        const to = [WRITER]
        const text = `question ${round} with a few words`
        posts.chat.push(a.chat.post({ text, to }) ?? "")
        posts.help.push(b.help.post({ text, to }) ?? "")
        await sleep(150)
        if (round % 3 === 1) await rebootSafely(backstage, id)
        // A kick would drop them too, but the room does not go cold while the old ticket is valid.
        if (round % 4 === 2) network.cut()
        await sleep(150)
      }
      const drops = tabs.map((tab) => tab.drops(id).length)
      expect(!drops.includes(0), "someone did not drop")
      return `${drops.join(" and ")} drops`
    })

    await step("nothing was lost, and nothing went in twice", async () => {
      await Promise.all(sides.map(({ doc }) => doc.saved(30_000)))
      await alike(
        sides.map(({ doc }) => doc),
        20_000,
      )
      const { text } = a.doc
      for (const word of words) same(times(text, word), 1, word)
      same([a.doc.unmerged, b.doc.unmerged], [[], []], "the unmerged text")
      const pairs = [
        [a.chat, b.chat, posts.chat],
        [a.help, b.help, posts.help],
      ] as const
      // With the agent free, the question arrives one frame before its answer starts.
      const isOver = (conversation: Conversation, sent: string[]) => {
        const { messages, answering, waiting, outgoing, isLoading } =
          conversation.get()
        const answered = new Set(messages.flatMap(questionsOf))
        const isBusy = answering.length || waiting.length || outgoing.length
        return !isLoading && !isBusy && sent.every((id) => answered.has(id))
      }
      const over = () =>
        pairs.every(([mine, theirs, sent]) =>
          [mine, theirs].every((conversation) => isOver(conversation, sent)),
        )
      await until(over, "the end of the answers", { ms: 30_000 })
      for (const [mine, theirs, sent] of pairs) {
        same(idsOf(theirs), idsOf(mine), "the two screens")
        const { messages } = mine.get()
        const asked = idsOf(mine).filter((m) => sent.includes(m))
        same(asked, sent, "the questions, in order")
        const answers = messages.filter((m) => m.actor === WRITER)
        same(answers.flatMap(questionsOf), sent, "one answer per question")
        const texts = new Map(messages.map((m) => [m.id, textOf(m)]))
        for (const answer of answers) {
          const asked = questionsOf(answer).map((id) => texts.get(id) ?? "")
          same(textOf(answer), echoOf(asked), "the whole answer")
        }
      }
    })

    await step(
      "the API has it all, and a cold room comes back equal",
      async () => {
        await delivered(backstage, id, 30_000)
        const { text } = a.doc
        expect(
          (await inApi(backstage, id)) === text,
          "the doc in the API is different",
        )
        const conversations = [a.chat, a.help]
        const said = conversations.map((conversation) =>
          conversation.get().messages.map(textOf),
        )
        const stored = () =>
          Promise.all(
            conversations.map((f) => backstage.store.messages(id, f.id)),
          )
        const isKept = async () =>
          (await stored()).every((all, i) => all.length === said[i]?.length)
        await until(isKept, "the conversations in the API", {
          ms: 20_000,
          every: 250,
        })
        const kept = (await stored()).map((all) => all.map(textOf))
        same(kept, said, "the conversations in the API")
        for (const tab of tabs) tab.leave()
        await cool(backstage, id)
        const carla = new Tab(backstage, "carla")
        try {
          const doc = await carla.write(id)
          expect(doc.text === text, "the doc came back different")
          const again = await Promise.all(
            conversations.map((f) => carla.open(id, f.id)),
          )
          const back = again.map((conversation) =>
            conversation.get().messages.map(textOf),
          )
          same(back, said, "the conversations")
        } finally {
          carla.leave()
        }
        const count = said.flat().length
        return `${Math.round(text.length / 1e5) / 10} MB and ${count} messages`
      },
    )
  } finally {
    network.restore()
    for (const tab of tabs) tab.leave()
  }
}
