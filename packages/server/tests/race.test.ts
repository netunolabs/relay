import { describe, expect, test } from "vitest"
import * as Y from "yjs"
import { editDoc } from "../src/doc.ts"
import { errorOf, FakeRelay, ROOM } from "./fake-relay.ts"

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
const REVOKED = { code: "revoked", status: 403, failed: [] }

/** Reads the permission, the person loses it, and only then the API uses what it read. */
async function race() {
  const fake = await FakeRelay.open()
  const relay = fake.client()
  const iat = Date.now()
  await wait(5)
  const kick = { who: ["user:ana"], rooms: [ROOM], at: Date.now() }
  await relay.kick(kick)
  await wait(5)
  return { fake, relay, iat }
}

describe("someone who loses access between the read and the signature", () => {
  const ana = { person: "user:ana", session: "s1", name: "Ana" }

  test("does not enter with a new ticket from an old read", async () => {
    const { fake, relay, iat } = await race()
    const ask = { ...ana, room: ROOM, level: "write" } as const
    const { ticket } = await relay.createTicket({ ...ask, iat })
    expect(await fake.knock(ticket)).toBe("kicked")
    const fresh = await relay.createTicket({ ...ask, iat: Date.now() })
    expect(await fake.knock(fresh.ticket)).toBe("entered")
  })

  test("does not enter through the agent that acts for them", async () => {
    const { fake, relay, iat } = await race()
    const { ticket } = await relay.createTicket({
      ...{ agent: "agent:writer", by: "user:ana", name: "Writer" },
      ...{ room: ROOM, level: "write", iat },
    })
    expect(await fake.knock(ticket)).toBe("kicked")
  })

  test("does not enter even with the kick in the same millisecond", async () => {
    const fake = await FakeRelay.open()
    const relay = fake.client()
    const at = Date.now()
    await relay.kick({ who: ["session:s1"], rooms: [ROOM], at })
    const ask = { ...ana, room: ROOM, level: "write", iat: at } as const
    const { ticket } = await relay.createTicket(ask)
    expect(await fake.knock(ticket)).toBe("kicked")
  })

  test("does not write a message", async () => {
    const { fake, relay, iat } = await race()
    const message = { actor: "agent:writer", by: "user:ana", iat, text: "hi" }
    const sent = relay.room(ROOM).conversation("chat").post(message)
    expect(await errorOf(sent)).toEqual(REVOKED)
    expect(fake.room().messages).toEqual([])
  })

  test("does not change the doc, and the edit is not repeated", async () => {
    const { fake, relay, iat } = await race()
    const edit = {
      ...{ actor: "agent:writer", by: "user:ana", iat },
      ...{ name: "Writer", editorVersion: 1 },
    }
    const edited = editDoc(relay.room(ROOM), edit, (doc) =>
      doc.getXmlFragment("body").insert(0, [new Y.XmlElement("paragraph")]),
    )
    expect(await errorOf(edited)).toEqual(REVOKED)
    expect(fake.room().edits).toEqual([])
    expect(fake.calls.filter((c) => c.path.endsWith("edit")).length).toBe(1)
  })
})
