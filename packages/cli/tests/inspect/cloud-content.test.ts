import { afterAll, beforeAll, expect, test } from "vitest"
import { contentOf } from "../../src/inspect/cloud/content.ts"
import { openStage, type Stage } from "../stage.ts"
import { until } from "../tab.ts"

let stage: Stage
beforeAll(async () => {
  stage = await openStage()
}, 30_000)
afterAll(() => stage.stop())

test("a real room tells who is in it and what was written", async () => {
  const [ana, bia] = await stage.pair("room")
  const text = await ana.text()
  text.write("Once upon a time")
  await text.saved()
  const chat = await bia.chat()
  chat.conversation.post({ text: "hi, ana" })
  await until(() => chat.said.length === 1, "the message")

  const { info, people, doc, conversation, history } = contentOf(
    ...([stage.relay, async (room: string) => room === "room", true] as const),
  )
  if (!info || !people || !doc || !conversation || !history)
    throw new Error("a panel is missing")
  const { blocks, connections } = await info("room")
  expect(connections).toBe(2)
  expect(blocks.map(({ block }) => block).sort()).toEqual([
    "conversation:chat",
    "doc",
  ])
  const { people: here } = await people("room")
  expect(here.map(({ actor }) => actor).sort()).toEqual([
    "user:ana",
    "user:bia",
  ])
  for (const one of here)
    expect(one).toMatchObject({ line: null, ticket: null })
  expect((await doc("room")).fields[0]?.text).toContain("Once upon a time")
  const { messages } = await history("room", "chat", {})
  expect(messages).toEqual((await conversation("room", "chat")).messages)
  expect(messages[0]?.parts).toEqual([{ type: "text", text: "hi, ana" }])

  const before = stage.engine.idsOf("Room")
  await expect(info("other")).rejects.toThrow("is not in the metrics")
  await expect(history("other", "chat", {})).rejects.toThrow("is not in")
  expect(stage.engine.idsOf("Room")).toEqual(before)
}, 30_000)
