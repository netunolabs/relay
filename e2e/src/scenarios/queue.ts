import { setTimeout as sleep } from "node:timers/promises"
import type { Conversation } from "@netunolabs/relay-client"
import { questionsOf } from "@netunolabs/relay-contract"
import { echoOf } from "../api/agent.ts"
import { postAsAgent } from "../api/posts.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { answeringOf, lastOf, list } from "./conversation.ts"
import { cool, newRoom, reboot, Tab } from "./tab.ts"

const WRITER = "agent:writer"
const FULL = 50

const queueOf = (conversation: Conversation) =>
  conversation.get().waiting.map(({ id }) => id)
const isIdle = (conversation: Conversation) => {
  const { answering, waiting } = conversation.get()
  return !answering.length && !waiting.length
}
/** Who sent the last message, how it ended and what it answers. */
const endOf = (conversation: Conversation) => {
  const last = lastOf(conversation)
  return [last?.actor, last?.by, last?.status, questionsOf(last ?? {})]
}

/** Two people in the same conversation. */
async function pair(backstage: Backstage) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const [a, b] = await Promise.all([ana.open(room), bia.open(room)])
  const both = async (
    ok: (conversation: Conversation) => unknown,
    what: string,
  ) => {
    for (const conversation of [a, b]) await until(() => ok(conversation), what)
  }
  /** Sends, and waits for both screens to show it: the questions keep the order of the conversation. */
  const ask = async (
    conversation: Conversation,
    text: string,
    to = [WRITER],
  ) => {
    const id = conversation.post({ text, to }) ?? ""
    await both((f) => f.get().messages.some((m) => m.id === id), text)
    return id
  }
  const leave = () => {
    ana.leave()
    bia.leave()
  }
  return { ...{ room, ana, bia, a, b }, both, ask, leave }
}

async function order(backstage: Backstage, step: Step) {
  const { agents, access } = backstage
  const { room, ana, bia, a, b, both, ask, leave } = await pair(backstage)
  /** The agent stays busy until someone dictates the end. */
  const occupy = async (word: string) => {
    await ask(a, "/dictate")
    await agents.say(WRITER, word)
    await both((f) => answeringOf(f) === word, "the first word")
  }
  try {
    await step("what arrives while it answers gets one answer", async () => {
      const before = await agents.started(WRITER)
      await occupy("wait ")
      const ids = [
        await ask(b, "from bia"),
        await ask(a, "from ana"),
        await ask(b, "and one more"),
      ]
      const people = [bia.person, ana.person, bia.person]
      const queue = ids.map((id, i) => ({ id, agent: WRITER, by: people[i] }))
      for (const f of [a, b]) same(f.get().waiting, queue, "the queue")
      await agents.say(WRITER, null)
      const text = echoOf(["from bia", "from ana", "and one more"])
      await both((f) => list(f).at(-1) === text, "the answer")
      const end = [WRITER, bia.person, "done", ids]
      for (const f of [a, b]) same(endOf(f), end, "what it answers")
      same([a, b].map(isIdle), [true, true], "nothing pending")
      same(list(a), list(b), "both screens")
      const count = (await agents.started(WRITER)) - before
      same(count, 2, "how many times the agent started")
    })

    await step("stopping the answer does not stop the queue", async () => {
      await occupy("the first ")
      const next = await ask(b, "the second")
      const { id = "" } = b.get().answering[0] ?? {}
      expect(b.stop(id), "the request was not sent")
      const text = echoOf(["the second"])
      await both((f) => list(f).at(-1) === text, "the second answer")
      const stopped = a.get().messages.find((m) => m.id === id)
      const how = [stopped?.status, stopped?.stoppedBy]
      same(how, ["stopped", bia.person], "the first")
      same(endOf(a), [WRITER, bia.person, "done", [next]], "the second")
    })

    await step(
      "a message leaves the queue, and stays in the conversation",
      async () => {
        await occupy("wait ")
        const [gone, kept] = [
          await ask(a, "forget it"),
          await ask(b, "this stays"),
        ]
        expect(b.stop(gone), "the request was not sent")
        await both(
          (f) => queueOf(f).join() === kept,
          "the message out of the queue",
        )
        await agents.say(WRITER, null)
        const text = echoOf(["this stays"])
        await both((f) => list(f).at(-1) === text, "the answer")
        same(
          endOf(a),
          [WRITER, bia.person, "done", [kept]],
          "the one that stayed",
        )
        expect(
          list(a).includes("forget it"),
          "it is gone from the conversation",
        )
      },
    )

    await step("a failed answer can be asked again, whole", async () => {
      await occupy("wait ")
      const ids = [await ask(a, "one"), await ask(b, "other")]
      await access.set(WRITER, room, null)
      await agents.say(WRITER, null)
      await both((f) => lastOf(f)?.reason === "not_found", "the failure")
      same(endOf(b), [WRITER, ana.person, "failed", ids], "the one that failed")
      await access.set(WRITER, room, "write")
      const { id = "" } = lastOf(b) ?? {}
      expect(b.askAgain(id), "the request was not sent")
      const text = echoOf(["one", "other"])
      await both((f) => list(f).at(-1) === text, "the new one")
      same(endOf(a), [WRITER, bia.person, "done", ids], "who asked again")
    })

    await step(
      "whoever loses access takes out only what they asked",
      async () => {
        await occupy("wait ")
        await ask(b, "/dictate from bia")
        const kept = await ask(a, "/dictate from ana")
        await agents.say(WRITER, null)
        const isJoint = (f: Conversation) =>
          f.get().answering[0]?.answers?.length === 2
        await both(isJoint, "the answer to both")
        await agents.say(WRITER, "for both ")
        await until(() => answeringOf(a) === "for both ", "the word")
        const { id } = a.get().answering[0] ?? {}
        const before = await agents.started(WRITER)
        await backstage.allow(bia.person, room, "read")
        const isOnlyHers = () => a.get().answering[0]?.replyTo === kept
        await until(isOnlyHers, "the answer only to ana")
        const cut = a.get().messages.find((m) => m.id === id)
        const how = [cut?.status, cut?.reason, cut?.by]
        same(
          how,
          ["interrupted", "revoked", bia.person],
          "the one that stopped",
        )
        // Until the new request reaches the API, the word would go to the answer that stopped.
        const isAsked = async () => (await agents.started(WRITER)) > before
        await until(isAsked, "the start of the agent", { every: 20 })
        await agents.say(WRITER, "only for ana ")
        await until(
          () => answeringOf(a) === "only for ana ",
          "the word for her",
        )
        await agents.say(WRITER, null)
        await until(() => !a.get().answering.length, "the end")
        same(endOf(a), [WRITER, ana.person, "done", [kept]], "the one for ana")
      },
    )
  } finally {
    leave()
  }
}

async function crowd(backstage: Backstage, step: Step) {
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  const team = ["agent:a", "agent:b", "agent:c"]
  try {
    const a = await ana.open(room)
    const help = await ana.open(room, "help")
    const answers = (conversation: Conversation) =>
      conversation.get().messages.filter(({ replyTo }) => replyTo)

    await step("with no free slot in the room, the fourth waits", async () => {
      help.post({ text: "/silence", to: team })
      await until(() => help.get().answering.length === 3, "the three answers")
      const id = a.post({ text: "the fourth", to: [WRITER] })
      await until(() => queueOf(a).length, "the fourth in the queue")
      same(
        [queueOf(a), a.get().answering],
        [[id], []],
        "in the other conversation",
      )
      help.stop(help.get().answering[0]?.id ?? "")
      await until(
        () => list(a).at(-1) === echoOf(["the fourth"]),
        "the answer to the fourth",
      )
    })

    await step(
      "with a full queue, the message goes back to its author",
      async () => {
        for (const { id } of help.get().answering) help.stop(id)
        await until(() => isIdle(help), "the end of the three")
        a.post({ text: "/silence", to: team })
        await until(() => a.get().answering.length === 3, "the three busy")
        const before = answers(a).length
        const texts = Array.from({ length: 16 }, (_, i) => `question ${i}`)
        for (const text of texts) a.post({ text, to: team })
        a.post({ text: "the last", to: team.slice(0, 2) })
        const late = a.post({ text: "did not fit", to: team.slice(2) }) ?? ""
        const refused = () => a.get().outgoing.find((p) => p.id === late)?.code
        same(await until(refused, "the refusal"), "busy", "the reason")
        same(queueOf(a).length, FULL, "how many wait")
        expect(!list(a).includes("did not fit"), "it got into the conversation")
        for (const { id } of a.get().answering) a.stop(id)
        await until(() => !queueOf(a).length, "the empty queue")
        a.retry(late)
        const isOver = () => isIdle(a) && !a.get().outgoing.length
        await until(isOver, "an answer to everything", { ms: 20_000 })
        const all = answers(a).slice(before)
        const byAgent = (agent: string) =>
          all.filter((m) => m.actor === agent && m.status === "done")
        const asked = team.map((agent) => byAgent(agent).flatMap(questionsOf))
        same(
          asked.map(({ length }) => length),
          [17, 17, 17],
          "the questions each one answered",
        )
      },
    )
  } finally {
    ana.leave()
  }
}

async function defaults(backstage: Backstage, step: Step) {
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  const other = "agent:reviewer"
  const answered = async (conversation: Conversation, text: string) => {
    conversation.post({ text })
    await until(
      () => list(conversation).at(-1) === echoOf([text]),
      "the answer",
    )
    return lastOf(conversation)?.actor
  }
  try {
    await backstage.store.setAgents(room, "chat", [WRITER])
    const a = await ana.open(room)

    await step(
      "the conversation opens with the agents it always calls",
      async () => {
        same(await answered(a, "calling nobody"), WRITER, "who answered")
        const [asked] = a.get().messages
        same(asked?.to, [WRITER], "who it asked")
      },
    )

    await step("a message from an agent does not call them", async () => {
      const { length } = list(a)
      await postAsAgent(backstage, {
        ...{
          room,
          conversation: "chat",
          agent: "agent:routine",
          by: ana.person,
        },
        text: "just a notice",
      })
      await until(() => list(a).length > length, "the notice")
      same([lastOf(a)?.to, isIdle(a)], [undefined, true], "nobody answers")
    })

    await step("the API changes who they are, with the room open", async () => {
      await backstage.setConversationAgents(room, "chat", [other])
      same(await answered(a, "and now"), other, "who answered")
      a.post({ text: "both", to: [WRITER] })
      const both = () =>
        list(a).filter((said) => said === echoOf(["both"])).length === 2
      await until(both, "both answers")
    })

    await step("and a cold room comes back with the current ones", async () => {
      const stored = () => backstage.store.messages(room, "chat")
      const isKept = async () => (await stored()).length === list(a).length
      await until(isKept, "the delivery", { every: 100 })
      ana.leave()
      await cool(backstage, room)
      const again = new Tab(backstage, "ana")
      try {
        const conversation = await again.open(room)
        same(await answered(conversation, "back again"), other, "who answered")
        await backstage.setConversationAgents(room, "chat", [])
        const id = conversation.post({ text: "to nobody" })
        await until(() => lastOf(conversation)?.id === id, "the message")
        same(
          [lastOf(conversation)?.to, isIdle(conversation)],
          [undefined, true],
          "without an agent",
        )
      } finally {
        again.leave()
      }
    })
  } finally {
    ana.leave()
  }
}

async function goingOn(backstage: Backstage, step: Step) {
  const { agents, faults } = backstage
  const { room, ana, a, b, both, ask, leave } = await pair(backstage)
  const once = async (work: () => Promise<unknown>) => {
    const before = await agents.started(WRITER)
    await work()
    const count = (await agents.started(WRITER)) - before
    same(count, 1, "how many times the agent started")
  }
  try {
    await step(
      "the connection drops many times, and nothing is missing or doubled",
      () =>
        once(async () => {
          // Each connection lets two words through, and cuts the third midway.
          await faults.set("turn", { cutAfter: 6 })
          const text = "one two three four five 😀 six"
          const id = await ask(a, text)
          const isOver = (f: Conversation) => lastOf(f)?.replyTo === id
          await until(() => isOver(a), "the answer", { ms: 30_000 })
          await both(isOver, "the answer on both screens")
          await faults.clear()
          for (const f of [a, b]) {
            same(list(f).at(-1), echoOf([text]), "the text")
            same(lastOf(f)?.status, "done", "how it ended")
          }
        }),
    )

    await step("an answer that was lost whole goes on too", () =>
      once(async () => {
        await faults.set("turn", { lost: true })
        const before = await agents.started(WRITER)
        const id = await ask(a, "/dictate")
        const isLost = async () => (await agents.started(WRITER)) > before
        await until(isLost, "the start of the agent", { every: 20 })
        await agents.say(WRITER, "early ")
        await faults.clear()
        await both((f) => answeringOf(f) === "early ", "the first word")
        await agents.say(WRITER, null)
        await both((f) => lastOf(f)?.replyTo === id, "the end")
        same(lastOf(b)?.status, "done", "how it ended")
      }),
    )

    await step(
      "the room restarts, and the answer and the queue go on",
      async () => {
        const before = await agents.started(WRITER)
        const first = await ask(a, "/dictate")
        await agents.say(WRITER, "before ")
        await both((f) => answeringOf(f) === "before ", "the first word")
        const ids = [await ask(b, "and then"), await ask(a, "and at the end")]
        await reboot(backstage, room)
        await agents.say(WRITER, "during ")
        const patience = { ms: 20_000 }
        for (const f of [a, b])
          await until(
            () => answeringOf(f) === "before during ",
            "the answer back",
            patience,
          )
        for (const f of [a, b]) same(queueOf(f), ids, "the queue")
        await agents.say(WRITER, "after ")
        await agents.say(WRITER, null)
        const text = echoOf(["and then", "and at the end"])
        await both((f) => list(f).at(-1) === text, "the answer to the queue")
        const whole = a.get().messages.find((m) => m.replyTo === first)
        same([whole?.status, whole?.reason], ["done", undefined], "the first")
        expect(
          list(b).includes("before during after "),
          "part of it is missing",
        )
        same(list(a), list(b), "both screens")
        const count = (await agents.started(WRITER)) - before
        same(count, 2, "how many times the agent started")
      },
    )

    await step(
      "one that did not start before the crash is asked again",
      async () => {
        await faults.set("turn", { slowMs: 5_000 })
        const id = await ask(a, "still there?")
        await both((f) => f.get().answering.length, "the answer under way")
        await reboot(backstage, room)
        await faults.clear()
        // Without a mark, the room cannot know if the agent did any work: the person decides.
        const end = [WRITER, ana.person, "interrupted", [id]]
        await both(
          (f) => lastOf(f)?.replyTo === id,
          "the end of the lost answer",
        )
        for (const f of [a, b]) same(endOf(f), end, "how it ended")
        const lost = lastOf(b)
        same([lost?.reason, lost?.parts], ["restart", []], "the reason")
        b.askAgain(lost?.id ?? "")
        const text = echoOf(["still there?"])
        await both((f) => list(f).at(-1) === text, "the answer")
      },
    )

    await step("a stop after the crash stops the agent", async () => {
      await ask(a, "/dictate")
      await agents.say(WRITER, "do not end ")
      await both((f) => answeringOf(f) === "do not end ", "the first word")
      // The room saves every 1 s: before that, a stop after the restart would lose the word.
      await sleep(1_500)
      await reboot(backstage, room)
      // Only one click: what is lost with the crashed room, the client sends again.
      const stopped = () => b.stop(b.get().answering[0]?.id ?? "")
      await until(() => answeringOf(b) && stopped(), "the answer back", {
        ms: 20_000,
      })
      await both((f) => lastOf(f)?.status === "stopped", "the stopped answer")
      same(list(a).at(-1), "do not end ", "what it said")
      const isOver = async () => (await agents.ended(WRITER)) === "room"
      await until(isOver, "the end of the agent", { every: 100 })
    })
  } finally {
    await faults.clear()
    leave()
  }
}

/** The queue of each agent, and the answers that go on after a crash. */
export async function queue(backstage: Backstage, step: Step) {
  await order(backstage, step)
  await crowd(backstage, step)
  await defaults(backstage, step)
  await goingOn(backstage, step)
}
