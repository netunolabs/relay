import type { Conversation } from "@netunolabs/relay-client"
import type { Part } from "@netunolabs/relay-contract"
import { permit } from "../api/access.ts"
import { textOf } from "../api/agent.ts"
import { postAsAgent } from "../api/posts.ts"
import type { Backstage } from "../backstage.ts"
import { codeOf, expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { cool, newRoom, Tab } from "./tab.ts"

const WRITER = "agent:writer"
const said = (parts: readonly Part[]) =>
  parts.map((p) => (p.type === "text" ? p.text : `[${p.name}]`)).join("")
export const list = (conversation: Conversation) =>
  conversation.get().messages.map((m) => said(m.parts))
export const lastOf = (conversation: Conversation) =>
  conversation.get().messages.at(-1)
export const answeringOf = (conversation: Conversation) =>
  said(conversation.get().answering[0]?.parts ?? [])

async function answers(backstage: Backstage, step: Step) {
  const room = newRoom()
  const tabs = ["ana", "bia", "carla"].map((name) => new Tab(backstage, name))
  const [ana, bia, carla] = tabs as [Tab, Tab, Tab]
  const { agents } = backstage
  try {
    const [a, b] = await Promise.all([ana.open(room), bia.open(room)])

    await step(
      "a message reaches everyone, and the agent answers",
      async () => {
        a.post({ text: "good morning 😀", to: [WRITER] })
        const want = ["good morning 😀", "You said: good morning 😀"]
        for (const f of [a, b])
          await until(() => list(f).length === 2, "the answer")
        same([list(a), list(b)], [want, want], "what each one sees")
        const { actor, by, status, replyTo } = lastOf(b) ?? {}
        const asked = b.get().messages[0]?.id
        const who = [WRITER, ana.person, "done", asked]
        same([actor, by, status, replyTo], who, "whose answer it is")
        same([a.get().outgoing, a.get().answering], [[], []], "nothing pending")
      },
    )

    await step(
      "someone who arrives midway gets what was already said",
      async () => {
        a.post({ text: "/dictate count slowly", to: [WRITER] })
        await until(() => a.get().answering.length, "the start of the answer")
        await agents.say(WRITER, "one ")
        await until(() => answeringOf(b) === "one ", "the first word")
        const c = await carla.open(room)
        await until(() => answeringOf(c) === "one ", "what was already said")
        await agents.say(WRITER, "two ")
        for (const f of [a, b, c])
          await until(() => answeringOf(f) === "one two ", "both words")
        await agents.say(WRITER, null)
        for (const f of [a, b, c])
          await until(
            () => said(lastOf(f)?.parts ?? []) === "one two ",
            "the end",
          )
        same([list(a), a.get().answering], [list(c), []], "all see the same")
      },
    )

    await step("any writer can stop the answer", async () => {
      a.post({ text: "/dictate do not finish", to: [WRITER] })
      await until(() => b.get().answering.length, "the start of the answer")
      await agents.say(WRITER, "I was going to say")
      await until(() => answeringOf(b), "the first word")
      expect(b.stop(b.get().answering[0]?.id ?? ""), "the request was not sent")
      await until(() => !a.get().answering.length, "the stop")
      const { status, stoppedBy, parts = [] } = lastOf(a) ?? {}
      const want = ["stopped", bia.person, "I was going to say"]
      same([status, stoppedBy, said(parts)], want, "how it was left")
      const stopped = async () => (await agents.ended(WRITER)) === "room"
      await until(stopped, "the agent knowing", { every: 100 })
    })

    await step(
      "the API gets the conversation, and a cold room comes back from it",
      async () => {
        const stored = () => backstage.store.messages(room, "chat")
        const kept = async () => (await stored()).length === list(a).length
        await until(kept, "the delivery", { every: 100 })
        const before = list(a)
        same((await stored()).map(textOf), before, "in the API")
        for (const tab of tabs) tab.leave()
        await cool(backstage, room)
        const again = new Tab(backstage, "bia")
        same(list(await again.open(room)), before, "the conversation")
        again.leave()
      },
    )
  } finally {
    for (const tab of tabs) tab.leave()
  }
}

async function several(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const { say } = backstage.agents
  const stored = async (conversation: string) =>
    (await backstage.store.messages(room, conversation)).map(textOf)
  try {
    const open = (tab: Tab) =>
      Promise.all([tab.open(room, "chat"), tab.open(room, "help")])
    const [[chat, help], [hers, side]] = await Promise.all([
      open(ana),
      open(bia),
    ])

    await step("two conversations in one room do not mix", async () => {
      chat.post({ text: "/dictate for the chat", to: ["agent:one"] })
      side.post({ text: "/dictate for the help", to: ["agent:two"] })
      const both = [hers, help]
      await until(
        () => both.every((f) => f.get().answering.length === 1),
        "the two answers",
      )
      await say("agent:one", "one ")
      await say("agent:two", "two ")
      await until(
        () => answeringOf(hers) === "one " && answeringOf(help) === "two ",
        "the first word of each",
      )
      expect(
        hers.stop(hers.get().answering[0]?.id ?? ""),
        "the request was not sent",
      )
      for (const f of [chat, hers])
        await until(() => lastOf(f)?.status === "stopped", "the first stopped")
      await say("agent:two", "goes on ")
      await until(
        () => answeringOf(help) === "two goes on ",
        "more of the other",
      )
      await say("agent:two", null)
      for (const f of [help, side])
        await until(() => list(f).length === 2, "the end of the other")
      same(list(hers), ["/dictate for the chat", "one "], "the first")
      same(list(side), ["/dictate for the help", "two goes on "], "the other")
      same([ana.tickets, bia.tickets], [1, 1], "the tickets")
    })

    await step("each one has its own history in the API", async () => {
      const both = () => Promise.all([stored("chat"), stored("help")])
      const kept = async () => (await both()).every((all) => all.length === 2)
      await until(kept, "the delivery", { every: 100 })
      same(await both(), [list(hers), list(side)], "both")
    })

    await step("a deleted one disappears, and the other goes on", async () => {
      await backstage.eraseConversation(room, "help")
      await until(() => help.get().error, "ana knowing")
      same([help.get().error, list(help)], ["not_found", []], "the deleted one")
      chat.post({ text: "still here" })
      await until(() => list(hers).includes("still here"), "the message")
      same([ana.drops(room), bia.drops(room)], [[], []], "nobody dropped")
    })

    await step("the room only delivers the one that is left", async () => {
      const kept = async () => (await stored("chat")).includes("still here")
      await until(kept, "the delivery", { every: 100 })
      same(await stored("help"), [], "the deleted one, in the API")
      const info = backstage.relay.room(room).ask<{ blocks: object }>("info")
      const { blocks } = await info
      same(
        Object.keys(blocks),
        ["conversation:chat"],
        "what the room still has",
      )
    })
  } finally {
    ana.leave()
    bia.leave()
  }
}

async function fromApi(backstage: Backstage, step: Step) {
  const room = newRoom()
  const post = (text: string, more: { to?: string[]; id?: string } = {}) =>
    postAsAgent(backstage, {
      ...{
        room,
        conversation: "chat",
        agent: "agent:routine",
        by: "user:ana",
        text,
      },
      ...more,
    })
  const chat = backstage.relay.room(room).conversation("chat")
  const ana = new Tab(backstage, "ana")
  const stored = () => backstage.store.messages(room, "chat")
  try {
    await step("in an empty room, an agent speaks first", async () => {
      const id = crypto.randomUUID()
      const first = await post("the report is out", { id })
      const again = await post("the report is out", { id })
      same(again, { ...first, repeated: true }, "the same request, again")
      const kept = async () => (await stored()).length
      await until(kept, "the delivery", { every: 100 })
      await cool(backstage, room)
      same(await post("the report is out", { id }), again, "with the room cold")
      const a = await ana.open(room)
      const [message] = a.get().messages
      const { actor, by } = message ?? {}
      same(list(a), ["the report is out"], "what ana sees")
      same([actor, by], ["agent:routine", ana.person], "whose it is")
    })

    await step("and it calls another one, which answers", async () => {
      const a = ana.conversation(room)
      await post("check this, please", { to: [WRITER] })
      await until(() => lastOf(a)?.actor === WRITER, "the answer")
      const { by, status } = lastOf(a) ?? {}
      same([by, status], [ana.person, "done"], "whose answer it is")
      same(list(a).at(-1), "You said: check this, please", "the text")
    })

    await step("the app posts, and calls an agent for someone", async () => {
      const a = ana.conversation(room)
      const iat = await permit(backstage.access, room, WRITER, ana.person)
      const say = (text: string, more: { by?: string; to?: string[] }) =>
        chat.post({ actor: "system:schedule", iat, text, ...more })
      const { length } = list(a)
      await say("the day started", {})
      await say("sum up the day", { by: ana.person, to: [WRITER] })
      const text = "You said: sum up the day"
      await until(() => list(a).at(-1) === text, "the answer")
      const who = a.get().messages.map(({ actor, by }) => [actor, by])
      const want = [
        ["system:schedule", null],
        ["system:schedule", ana.person],
        [WRITER, ana.person],
      ]
      same(who.slice(length), want, "whose each one is")
    })

    await step(
      "the id of one is no good for the message of another",
      async () => {
        const a = ana.conversation(room)
        const { id = "" } = a.get().messages[0] ?? {}
        const other = { actor: "user:eva", iat: Date.now(), text: "mine", id }
        same(await codeOf(chat.post(other)), "conflict", "the one from eva")
        expect(!list(a).includes("mine"), "it got in")
      },
    )
  } finally {
    ana.leave()
  }
}

async function failures(backstage: Backstage, step: Step) {
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  try {
    const a = await ana.open(room)
    const answered = async (text: string, ms: number) => {
      const { length } = a.get().messages
      a.post({ text, to: [WRITER] })
      await until(() => a.get().messages.length === length + 2, text, { ms })
      const { status, reason = null, parts = [] } = lastOf(a) ?? {}
      return [status, reason, said(parts)]
    }

    await step("an answer that does not finish says why", async () => {
      const broken = await answered("/error", 5_000)
      same(broken, ["failed", "model_failed", "I started, but"], "the error")
      const cut = await answered("/cut", 5_000)
      same(cut, ["interrupted", "cut", "I stopped midway"], "the cut")
      await backstage.access.set(WRITER, room, null)
      same(
        await answered("hi", 5_000),
        ["failed", "not_found", ""],
        "the refusal",
      )
      await backstage.access.set(WRITER, room, "write")
    })

    await step(
      "with the API down, the room tries three times and gives up",
      async () => {
        await backstage.faults.set("turn", { down: true })
        same(
          await answered("hi", 8_000),
          ["failed", "http_503", ""],
          "the failure",
        )
        await backstage.faults.clear()
        const back = await answered("hi", 5_000)
        same(back, ["done", null, "You said: hi"], "with the API back")
      },
    )
  } finally {
    await backstage.faults.clear()
    ana.leave()
  }
}

/** The conversations of a room, with the client, the relay and a real agent on the other side. */
export async function conversation(backstage: Backstage, step: Step) {
  await answers(backstage, step)
  await several(backstage, step)
  await fromApi(backstage, step)
  await failures(backstage, step)
}
