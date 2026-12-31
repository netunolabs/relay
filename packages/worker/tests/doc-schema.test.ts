import { evictDurableObject } from "cloudflare:test"
import { DOC } from "@netunolabs/relay-contract"
import { expect, test } from "vitest"
import {
  agentWrites,
  callEdit,
  DocPeer,
  editCall,
  FIELD,
  pageWith,
  Y,
} from "./doc-peer.ts"
import { info, inside, mockApi, stubOf, until, wiki } from "./harness.ts"
import { lay } from "./schema.ts"

const GEN = 9
/** Block 3 of the room: its entries start at this multiple of 2^32. */
const N = 3
const lineOf = (seq: number) => N * 2 ** 32 + seq

const blob = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer
const json = (value: unknown) =>
  blob(new TextEncoder().encode(JSON.stringify(value)))

/** A snapshot up to entry 1, and Ana's entry 2, not delivered yet, with one `op` done. */
async function build(name: string) {
  const at = Date.now() - 1_000
  const doc = pageWith("one")
  const state = Y.encodeStateAsUpdate(doc)
  const vector = Y.encodeStateVector(doc)
  doc.getXmlFragment(FIELD).push([new Y.XmlElement("paragraph")])
  const edit = Y.encodeStateAsUpdate(doc, vector)
  await inside(name, (sql) => {
    const own = {
      ...{ acked: 1, editor: 3, blocked: "", sent: 1, versioned: 0 },
      edited: '{"seq":1,"at":1}',
      "snapshot-retry": "[0,0]",
    }
    const notes = Object.entries(own).map(([k, v]) => [`${N}.${k}`, v])
    lay(sql, name, { notes: Object.fromEntries(notes) })
    sql.exec("INSERT INTO blocks VALUES (?, ?)", N, DOC)
    const row =
      "INSERT INTO log (id, kind, actor, at, data) VALUES (?, 'update', 'user:ana', ?, ?)"
    sql.exec(row, lineOf(1), at, blob(state))
    sql.exec(row, lineOf(2), at, blob(edit))
    const client = "INSERT INTO clients VALUES (?, ?, ?, ?)"
    sql.exec(client, GEN, "system:realtime", "system:realtime", at)
    sql.exec(client, doc.clientID, "user:ana", "user:ana", at)
    const part = "INSERT INTO snapshot VALUES (?, 1, ?)"
    sql.exec(part, "state", blob(state))
    sql.exec(part, "text", json({ [FIELD]: "one" }))
    sql.exec("INSERT INTO ops VALUES ('op-1', 2, ?)", at)
  })
  await evictDurableObject(stubOf(name))
  return doc
}

test("a doc from the first version opens with what it had", async () => {
  const api = mockApi()
  const name = wiki()
  const doc = await build(name)
  const ana = await DocPeer.join(name, "user:ana", { editor: 3 })
  expect(ana.text).toBe("one\n")
  expect(ana.page).toMatchObject({ write: true, editor: 3, gen: GEN })
  const again = editCall(ana.state, { op: "op-1", editor: 3 })
  expect((await callEdit(name, again)).body).toEqual({ seq: 2, repeated: true })
  expect((await agentWrites(name, "three", { editor: 3 })).body.seq).toBe(3)
  await ana.shows("one\n\nthree")
  const forged = await DocPeer.join(name, "user:mal", { editor: 3 })
  forged.doc.clientID = doc.clientID
  forged.type("x")
  expect(await forged.refusal()).toMatchObject({ code: "conflict" })
  expect((await info(name)).seq).toBe(3)
  // Entry 1 was already delivered: the room does not send it on its own.
  const first = () => api.batches.find((b) => b.room === name)
  await until(first, "delivered")
  expect(first()).toMatchObject({ block: DOC, from: 2 })
})
