import { fromBase64 } from "@netunolabs/relay-contract"
import { describe, expect, test } from "vitest"
import * as Y from "yjs"
import { editDoc } from "../src/doc.ts"
import { errorOf, FakeRelay, ROOM, refusal } from "./fake-relay.ts"

const writer = (change: object = {}) => ({
  ...{ actor: "agent:writer", by: "user:ana", iat: Date.now() },
  ...{ name: "Writer", editorVersion: 1, ...change },
})

function paragraph(text: string): Y.XmlElement {
  const block = new Y.XmlElement("paragraph")
  block.insert(0, [new Y.XmlText(text)])
  return block
}

const push =
  (text: string, field = "body") =>
  (doc: Y.Doc) =>
    doc.getXmlFragment(field).push([paragraph(text)])

const xmlOf = (doc: Y.Doc, field = "body") =>
  doc.getXmlFragment(field).toString()

describe("an edit through the API", () => {
  test("starts from what the room has now, and carries only what changed", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    await editDoc(room, writer(), push("one ".repeat(500)))
    const { doc } = fake.room()
    const before = xmlOf(doc)
    const done = await editDoc(room, writer(), push("two"))
    expect(done).toEqual({ seq: 2 })
    expect(xmlOf(doc)).toBe(`${before}<paragraph>two</paragraph>`)
    const { update } = fake.room().edits[1] ?? { update: "" }
    expect(fromBase64(update).length).toBeLessThan(100)
  })

  test("carries who writes, and what they publish", async () => {
    const fake = await FakeRelay.open()
    const edit = writer({ op: "op1", presence: { at: "body" } })
    await editDoc(fake.client().room(ROOM), edit, push("hi"))
    const { editorVersion: editor, ...rest } = edit
    const update = expect.any(String)
    expect(fake.room().edits).toEqual([{ ...rest, editor, update }])
  })

  test("touches more than one field at once, in several steps", async () => {
    const fake = await FakeRelay.open()
    const done = await editDoc(
      fake.client().room(ROOM),
      writer(),
      async (doc) => {
        push("Title", "title")(doc)
        await Promise.resolve()
        push("one")(doc)
        doc.getXmlFragment("body").delete(0, 1)
        push("two")(doc)
      },
    )
    expect(done.seq).toBe(1)
    const { doc, edits } = fake.room()
    expect(xmlOf(doc, "title")).toBe("<paragraph>Title</paragraph>")
    expect(xmlOf(doc)).toBe("<paragraph>two</paragraph>")
    expect(edits.length).toBe(1)
  })

  test("carries a deletion too", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    await editDoc(room, writer(), push("one"))
    await editDoc(room, writer(), (doc) =>
      doc.getXmlFragment("body").delete(0, 1),
    )
    expect(xmlOf(fake.room().doc)).toBe("")
  })

  test("does not go out if nothing changed", async () => {
    const fake = await FakeRelay.open()
    fake.room().seq = 7
    const done = await editDoc(fake.client().room(ROOM), writer(), () => {})
    expect(done).toEqual({ seq: 7 })
    expect(fake.calls.length).toBe(1)
  })

  test("with the same `op` writes only once", async () => {
    const fake = await FakeRelay.open()
    const room = fake.client().room(ROOM)
    const edit = writer({ op: "op1" })
    await editDoc(room, edit, push("hi"))
    const again = await editDoc(room, edit, push("hi"))
    expect(again).toEqual({ seq: 1, repeated: true })
    expect(xmlOf(fake.room().doc)).toBe("<paragraph>hi</paragraph>")
  })

  test("whose answer is lost does not write again when repeated", async () => {
    const fake = await FakeRelay.open()
    fake.lost.add("edit")
    const done = await editDoc(fake.client().room(ROOM), writer(), push("hi"))
    expect(done).toEqual({ seq: 1, repeated: true })
    expect(xmlOf(fake.room().doc)).toBe("<paragraph>hi</paragraph>")
  })

  test("with someone else's clientID, reads again and writes with a new one", async () => {
    const fake = await FakeRelay.open()
    const seen: number[] = []
    const change = (doc: Y.Doc) => {
      seen.push(doc.clientID)
      if (seen.length === 1) {
        fake.room().owners.set(doc.clientID, "user:bruno")
        push("from bruno")(fake.room().doc)
      }
      push("from the agent")(doc)
    }
    const done = await editDoc(fake.client().room(ROOM), writer(), change)
    expect(done).toEqual({ seq: 1 })
    expect(new Set(seen).size).toBe(2)
    expect(xmlOf(fake.room().doc)).toBe(
      "<paragraph>from bruno</paragraph><paragraph>from the agent</paragraph>",
    )
    const ops = fake.calls.flatMap((c) => c.body.op ?? [])
    expect([ops.length, new Set(ops).size]).toEqual([2, 1])
  })

  test("on a doc that went back in time reads again too, up to the third time", async () => {
    const fake = await FakeRelay.open()
    const state = () => ({
      ...{ status: 200, body: { seq: 0, editor: 0, data: "AAA=", text: {} } },
    })
    const gap = () => refusal("gap")
    fake.next.push(state, gap, state, gap, state, gap)
    const edited = editDoc(fake.client().room(ROOM), writer(), push("hi"))
    expect(await errorOf(edited)).toMatchObject({ code: "gap", status: 409 })
    expect(fake.calls.length).toBe(6)
  })

  test("without `iat` is not accepted by the room", async () => {
    const fake = await FakeRelay.open()
    const edit = writer({ iat: undefined })
    const edited = editDoc(fake.client().room(ROOM), edit, push("hi"))
    expect(await errorOf(edited)).toMatchObject({ code: "bad_request" })
    expect(xmlOf(fake.room().doc)).toBe("")
  })
})
