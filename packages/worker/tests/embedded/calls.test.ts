import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { beforeEach, describe, expect, test } from "vitest"
import type { Env } from "../../src/env.ts"
import entry from "../../src/index.ts"
import { env, infoOf, internal, mockApi, room, sayAs } from "../harness.ts"
import { delivered } from "./shelf.ts"

beforeEach(() => {
  mockApi()
})

test("the room says which mode it is in", async () => {
  expect(await infoOf(room())).toMatchObject({ mode: "embedded" })
})

describe("the `archive` call", () => {
  const ask = async (name: string, body: object, change: Partial<Env> = {}) => {
    const url = `https://relay.test/internal/rooms/${name}/archive`
    const text = JSON.stringify(body)
    const headers = await signedHeaders(env.INTERNAL_SECRET, "POST", url, text)
    const request = new Request(url, { method: "POST", headers, body: text })
    const res = await entry.fetch(request as never, { ...env, ...change })
    return { status: res.status, body: await res.json() }
  }

  test("shows everything the archive has of a block", async () => {
    const name = room()
    await sayAs(name, "hi", { id: "m1" })
    await delivered(name)
    expect(await ask(name, { block: "conversation:chat" })).toMatchObject({
      status: 200,
      body: {
        ...{ last: 1, rows: [{ seq: 1, actor: "agent:writer" }] },
        ...{ snapshot: null, clients: [], agents: [], gone: null },
      },
    })
    expect((await ask(name, { block: "x" })).status).toBe(400)
  })

  test("only exists with DEBUG, and where there is an archive", async () => {
    const block = { block: "conversation:chat" }
    const off = await ask(room(), block, { DEBUG: undefined })
    expect(off).toEqual({ status: 404, body: { code: "not_found" } })
    const none = await ask(room(), block, { UPSTREAM: "none" })
    expect(none).toEqual({ status: 409, body: { code: "disabled" } })
  })

  test("does not wake the room", async () => {
    const name = room()
    await ask(name, { block: "doc" })
    expect((await internal(name, "info")).ok).toBe(true)
    expect((await infoOf(name)).blocks).toEqual({})
  })
})
