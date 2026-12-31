import { createHash, createHmac } from "node:crypto"
import { afterEach, describe, expect, test, vi } from "vitest"
import { readCall, signedHeaders } from "../src/calls.ts"
import { CALL_MS } from "../src/index.ts"

const HOST = "https://relay.test"
const PATH = "/internal/rooms/test:1/event?x=1"
const T = 1_800_000_000_000
const REFUSED = { refused: "unauthenticated" }
const FOREIGN = { refused: "unsupported" }

afterEach(() => {
  vi.useRealTimers()
})

interface Signing {
  secret?: string
  time?: number | string
  id?: string
  method?: string
  path?: string
  body?: string
  protocol?: string
}

// A second implementation of the signature: with the package's own, a mistake in it would pass on
// both sides.
function sign({
  secret = "new",
  time = Date.now(),
  id = "call-1",
  method = "POST",
  path = PATH,
  body = "",
  protocol = "realtime.v1",
}: Signing = {}): Record<string, string> {
  const digest = createHash("sha256").update(body).digest("base64url")
  const text = [protocol, time, id, method, path, digest].join("\n")
  return {
    "x-realtime-protocol": protocol,
    "x-realtime-id": id,
    "x-realtime-time": String(time),
    "x-realtime-digest": digest,
    "x-realtime-signature": createHmac("sha256", secret)
      .update(text)
      .digest("base64url"),
  }
}

const read = (
  headers: Record<string, string>,
  { secrets = "new", method = "POST", path = PATH, body = "", max = 100 } = {},
) =>
  readCall(
    secrets,
    new Request(HOST + path, { method, headers, ...(body ? { body } : {}) }),
    max,
  )

describe("the signature", () => {
  test("is the one the contract describes, for a body with accents too", async () => {
    const body = '{"text":"café"}'
    const headers = await signedHeaders("new,old", "POST", HOST + PATH, body)
    const [time, id] = [headers["x-realtime-time"], headers["x-realtime-id"]]
    expect(headers).toEqual({
      "content-type": "application/json",
      ...sign({ time, id, body }),
    })
    expect(await read(headers, { body })).toEqual({ id, body })
  })

  test("during a swap, signs with the first secret and accepts either", async () => {
    const signed = await signedHeaders("new,old", "POST", HOST + PATH)
    expect(await read(signed, { secrets: "new" })).toMatchObject({ body: "" })
    expect(await read(signed, { secrets: "old" })).toEqual(REFUSED)
    const read2 = (secret: string) =>
      read(sign({ secret }), { secrets: "new,old" })
    for (const secret of ["new", "old"])
      expect(await read2(secret)).toEqual({ id: "call-1", body: "" })
    const spaced = read(sign({ secret: "old" }), { secrets: "new, old" })
    expect(await spaced).toEqual({ id: "call-1", body: "" })
    for (const secret of ["other", "new,old", ""])
      expect(await read2(secret)).toEqual(REFUSED)
  })

  test("with no secret at all, neither signs nor accepts", async () => {
    for (const secrets of ["", ","]) {
      const signing = signedHeaders(secrets, "POST", HOST + PATH)
      await expect(signing).rejects.toThrow("no secret")
      expect(await read(sign({ secret: "" }), { secrets })).toEqual(REFUSED)
    }
  })

  test("is valid for one minute, both ways", async () => {
    vi.useFakeTimers({ now: T, toFake: ["Date"] })
    for (const ms of [0, -CALL_MS, CALL_MS])
      expect(await read(sign({ time: T + ms }))).toMatchObject({ body: "" })
    for (const ms of [-CALL_MS - 1, CALL_MS + 1])
      expect(await read(sign({ time: T + ms }))).toEqual(REFUSED)
  })

  test("with a time or an id out of format is refused, even when right", async () => {
    for (const time of ["", "always", "NaN", "Infinity", -T, `${Date.now()}.5`])
      expect(await read(sign({ time })), String(time)).toEqual(REFUSED)
    for (const id of ["", "x".repeat(65), "a:b", "a b"])
      expect(await read(sign({ id })), id).toEqual(REFUSED)
  })

  test("does not work for another method, path, query or body", async () => {
    const good = sign({ body: "one" })
    const other = sign({ body: "two" })["x-realtime-digest"] ?? ""
    for (const change of [
      { method: "PUT", body: "one" },
      { path: "/internal/rooms/test:2/event?x=1", body: "one" },
      { path: "/internal/rooms/test:1/event?x=2", body: "one" },
      { path: "/internal/rooms/test:1/event", body: "one" },
    ])
      expect(await read(good, change), JSON.stringify(change)).toEqual(REFUSED)
    expect(await read(good, { body: "two" })).toEqual(REFUSED)
    const forged = { ...good, "x-realtime-digest": other }
    expect(await read(forged, { body: "two" })).toEqual(REFUSED)
    expect(await read(good, { body: "one" })).toMatchObject({ body: "one" })
  })

  test("covers the name of the room as it is, whatever it is", async () => {
    for (const room of ["Room.1", "a..b", "wiki:acme:42:x", "a:", "0_-"]) {
      const path = `/internal/rooms/${room}/event`
      const signed = await signedHeaders("new", "POST", HOST + path)
      for (const headers of [signed, sign({ path })])
        expect(await read(headers, { path }), room).toMatchObject({ body: "" })
    }
  })

  test("without one of the headers, or with an invalid signature, is refused", async () => {
    const good = sign()
    for (const name of Object.keys(good)) {
      if (name === "x-realtime-protocol") continue
      const { [name]: _, ...rest } = good
      expect(await read(rest), name).toEqual(REFUSED)
    }
    const half = good["x-realtime-signature"]?.slice(0, 22) ?? ""
    for (const signature of ["", "%%%", "A", half])
      expect(
        await read({ ...good, "x-realtime-signature": signature }),
      ).toEqual(REFUSED)
  })
})

describe("the protocol version", () => {
  test("when it is another, or missing, is refused with its own name, even if well signed", async () => {
    for (const protocol of ["realtime.v2", "realtime1", "REALTIME.V1", ""])
      expect(await read(sign({ protocol })), protocol).toEqual(FOREIGN)
    const { "x-realtime-protocol": _, ...unnamed } = sign()
    expect(await read(unnamed)).toEqual(FOREIGN)
  })

  test("comes before the signature: another version can have another secret", async () => {
    const headers = sign({ protocol: "realtime.v2", secret: "other" })
    expect(await read(headers)).toEqual(FOREIGN)
    const old = sign({
      protocol: "realtime.v2",
      time: Date.now() - 2 * CALL_MS,
    })
    expect(await read(old)).toEqual(FOREIGN)
  })

  test("is part of what is signed: changing it on the way does not work", async () => {
    const other = sign({ protocol: "realtime.v2" })
    const forged = { ...other, "x-realtime-protocol": "realtime.v1" }
    expect(await read(forged)).toEqual(REFUSED)
  })

  test("does not matter for someone who signed nothing", async () => {
    expect(await read({})).toEqual(REFUSED)
    expect(await read({ "x-realtime-protocol": "realtime.v2" })).toEqual(
      REFUSED,
    )
    expect(await read({ authorization: "Bearer x" })).toEqual(REFUSED)
  })
})

describe("the body", () => {
  test("fits up to the limit, counted in bytes", async () => {
    const big = { refused: "too_big" }
    const send = (body: string) => read(sign({ body }), { body, max: 10 })
    expect(await send("x".repeat(10))).toMatchObject({ body: "x".repeat(10) })
    expect(await send("ã".repeat(5))).toMatchObject({ body: "ã".repeat(5) })
    expect(await send("x".repeat(11))).toEqual(big)
    expect(await send("ã".repeat(6))).toEqual(big)
  })

  test("of an unsigned call is never read", async () => {
    const [body, method] = ["x".repeat(11), "POST"]
    const request = new Request(HOST + PATH, { method, body })
    expect(await readCall("new", request, 10)).toEqual(REFUSED)
    expect(request.bodyUsed).toBe(false)
  })
})
