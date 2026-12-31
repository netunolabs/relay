import { setTimeout as sleep } from "node:timers/promises"
import { conversationBlock, DOC } from "@netunolabs/relay-contract"
import { permit } from "../api/access.ts"
import { editAsAgent, paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { codeOf, expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { newRoom, othersIn, reboot, Tab, wires } from "./tab.ts"

const WRITER = "agent:writer"
/** A block that is only down is asked for again 1 to 2 s later. */
const AGAIN_MS = 4_000

async function screens(backstage: Backstage, step: Step) {
  const id = newRoom()
  const network = wires()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  try {
    const [a, b] = await Promise.all([ana.join(id), bia.join(id)])
    const [chat, doc] = [ana.conversation(id), ana.doc(id)]
    const heard: unknown[] = []
    b.onEvent.add((event) => {
      heard.push(event)
    })
    const isAlive = async (word: string) => {
      a.share({ word })
      const seen = () =>
        othersIn(b).some((p) => p.connections[0]?.presence.word === word)
      await until(seen, "bia seeing ana")
      expect(a.broadcast(word), "the event was not sent")
      await until(() => heard.includes(word), "bia hearing ana")
    }

    await step(
      "the doc and the conversation do not open, and the room goes on",
      async () => {
        await until(() => chat.get().error, "the error of the conversation")
        await until(
          () => doc.view.status.phase === "closed",
          "the close of the doc",
        )
        same(chat.get().error, "disabled", "the conversation")
        const over = { phase: "closed", reason: "disabled" }
        same(doc.view.status, over, "the doc")
        same([doc.isReady, doc.own.isEditable], [false, false], "the editor")
        await isAlive("first")
        same([ana.tickets, ana.phases(id)], [1, ["live"]], "the connection")
      },
    )

    await step("what someone writes does not go to the room", async () => {
      chat.post({ text: "nobody keeps this" })
      await sleep(500)
      same(network.sent("post"), [], "what left the browser")
      same(chat.get().messages, [], "the conversation")
    })

    await step("the browser does not keep asking", async () => {
      const once = [conversationBlock("chat"), DOC]
      same(network.asked(), once, "the requests")
      await sleep(AGAIN_MS)
      same(network.asked(), once, "the requests, after a while")
      await reboot(backstage, id)
      await until(() => ana.drops(id).length, "the drop")
      await until(() => a.get().status.phase === "live", "ana back")
      await until(() => b.get().status.phase === "live", "bia back")
      await isAlive("after the drop")
      await sleep(AGAIN_MS)
      same(network.asked(), once, "the requests, on another connection")
    })
  } finally {
    network.restore()
    ana.leave()
    bia.leave()
  }
}

async function calls(backstage: Backstage, step: Step) {
  const { relay, access } = backstage
  const [id, by] = [newRoom(), "user:ana"]
  const [room, iat] = [relay.room(id), await permit(access, id, WRITER, by)]
  const chat = room.conversation("chat")
  const message = { iat, text: "hi", to: [WRITER] }
  const asked: Record<string, () => Promise<unknown>> = {
    getDoc: () => room.getDoc(),
    getState: () => chat.getState(),
    getMessages: () => chat.getMessages(),
    setEditorVersion: () => room.setEditorVersion(2),
    setAgents: () => chat.setAgents([WRITER]),
    "post, from a person": () => chat.post({ ...message, actor: by }),
    "post, from an agent": () => chat.post({ ...message, actor: WRITER, by }),
    "post, from the app": () =>
      chat.post({ ...message, actor: "system:schedule", by }),
    editDoc: () =>
      editAsAgent(backstage, {
        ...{ room: id, agent: WRITER, name: "Writer", by, editor: 1 },
        change: (body) => body.push([paragraph("hi")]),
      }),
  }

  await step("the server SDK gets `disabled` in every call", async () => {
    const answers: Record<string, string> = {}
    for (const [name, call] of Object.entries(asked))
      answers[name] = await codeOf(call())
    const want = Object.keys(asked).map((name) => [name, "disabled"])
    same(answers, Object.fromEntries(want), "the answers")
    const { blocks } = await room.ask<{ blocks: object }>("info")
    same(blocks, {}, "what was created in the room")
    return `${want.length} calls`
  })

  await step("and deleting what never existed works", async () => {
    same(await codeOf(room.deleteDoc()), "entered", "the doc")
    same(await codeOf(chat.delete()), "entered", "the conversation")
  })
}

/** `none`: a doc or a conversation opens for nobody, and the rest of the room works in full. */
export async function disabled(backstage: Backstage, step: Step) {
  await screens(backstage, step)
  await calls(backstage, step)
}
