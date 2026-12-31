import { verifyTicket } from "@netunolabs/relay-contract/ticket"
import { describe, expect, test } from "vitest"
import { Relay, type TicketAsk } from "../src/index.ts"
import {
  CALLBACK_SECRET,
  errorOf,
  FakeRelay,
  KEY,
  ROOM,
  SECRET,
} from "./fake-relay.ts"

const JWKS = JSON.stringify({ keys: [KEY.publicJwk] })
const relay = new Relay({
  ...{ url: "https://relay.test/", key: KEY.privateJwk },
  ...{ secret: SECRET, callbackSecret: CALLBACK_SECRET },
})

const ana = (change: object = {}) =>
  ({
    ...{ person: "user:ana", session: "s1", name: "Ana" },
    ...{ room: ROOM, level: "write", iat: Date.now(), ...change },
  }) as TicketAsk

describe("a ticket", () => {
  test("for a person carries their session, and is valid for 60 s from the read", async () => {
    const ask = ana({ editorVersion: 3 })
    const { ticket, ...rest } = await relay.createTicket(ask)
    const { iat } = ask
    const expiresAt = iat + 60_000
    const url = "wss://relay.test"
    expect(rest).toEqual({ url, room: ROOM, level: "write", expiresAt })
    expect(await verifyTicket(ticket, JWKS, "https://relay.test")).toEqual({
      ...{ jti: expect.any(String), sub: "user:ana", sid: "s1", name: "Ana" },
      ...{ room: ROOM, level: "write", editor: 3, iat, exp: expiresAt },
      kid: "k1",
    })
  })

  test("for an agent carries the person it acts for", async () => {
    const { ticket } = await relay.createTicket({
      ...{ agent: "agent:writer", by: "user:ana", name: "Writer" },
      ...{ room: ROOM, level: "read", iat: Date.now() },
    })
    const claims = await verifyTicket(ticket, JWKS, "https://relay.test")
    expect(claims).toMatchObject({ sub: "agent:writer", by: "user:ana" })
    expect(claims).not.toHaveProperty("sid")
  })

  test("for a person without a session opens, and a kick still reaches them", async () => {
    const fake = await FakeRelay.open()
    const relay = fake.client()
    const { session: _, ...ask } = ana()
    const { ticket } = await relay.createTicket(ask as TicketAsk)
    const claims = await verifyTicket(ticket, JWKS, fake.url)
    expect(claims).toMatchObject({ sub: "user:ana" })
    expect(claims).not.toHaveProperty("sid")
    expect(await fake.knock(ticket)).toBe("entered")
    const next = await relay.createTicket(ask as TicketAsk)
    await relay.kick({ who: ["user:ana"], at: Date.now() })
    expect(await fake.knock(next.ticket)).toBe("kicked")
  })

  test("opens the door only once", async () => {
    const fake = await FakeRelay.open()
    const { ticket } = await fake.client().createTicket(ana())
    expect(await fake.knock(ticket)).toBe("entered")
    expect(await fake.knock(ticket)).toBe("bad_ticket")
  })

  test("at the limit of what the contract accepts still opens", async () => {
    const fake = await FakeRelay.open()
    const edge = { name: "a".repeat(200), iat: Date.now() + 4_000 }
    const { ticket } = await fake.client().createTicket(ana(edge))
    expect(await fake.knock(ticket)).toBe("entered")
  })

  test.each<[string, object]>([
    ["without `iat`", { iat: undefined }],
    ["with the time in seconds", { iat: Math.floor(Date.now() / 1_000) }],
    ["with a time in the future", { iat: Date.now() + 60_000 }],
    ["with a person without `user:`", { person: "ana" }],
    ["with an empty session", { session: "" }],
    ["with the token in place of the session", { session: "eyJhbGciOi.J9.x" }],
    ["with a malformed room", { room: "a b" }],
    ["with a level that does not exist", { level: "admin" }],
    ["with a name of 201 characters", { name: "a".repeat(201) }],
    ["with a version that is not an integer", { editorVersion: 1.5 }],
    ["for an agent with nobody behind it", { agent: "agent:writer" }],
    [
      "for a person and an agent at the same time",
      { agent: "agent:writer", by: "user:ana" },
    ],
  ])("%s is not signed", async (_, change) => {
    const error = await errorOf(relay.createTicket(ana(change)))
    expect(error).toEqual({ code: "bad_request", status: 400, failed: [] })
  })

  test("from a permission that is too old asks for another read", async () => {
    const old = ana({ iat: Date.now() - 60_000 })
    const error = await errorOf(relay.createTicket(old))
    expect(error).toMatchObject({ code: "expired", status: 403 })
  })
})
