import {
  CompactSign,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
  UnsecuredJWT,
} from "jose"
import { describe, expect, test } from "vitest"
import {
  type Claims,
  isAccepted,
  signTicket,
  verifyTicket,
} from "../src/ticket.ts"

async function keyPair(kid: string): Promise<{ secret: JWK; open: JWK }> {
  const pair = await generateKeyPair("Ed25519", { extractable: true })
  const { d, ...open } = await exportJWK(pair.privateKey)
  return { secret: { ...open, d, kid }, open: { ...open, kid } }
}

const [k1, k2, stranger] = [
  await keyPair("k1"),
  await keyPair("k2"),
  await keyPair("k1"),
]
const AUDIENCE = "https://relay.test"
const set = (...keys: object[]) => JSON.stringify({ keys })
const JWKS = set(k1.open, k2.open)

const ana = (change: Partial<Claims> = {}): Claims => {
  const iat = Date.now()
  return {
    ...{ jti: "j1", sub: "user:ana", sid: "s1", name: "Ana" },
    ...{ room: "test:1", level: "write", iat, exp: iat + 60_000 },
    ...change,
  }
}
const agent = (): Claims => {
  const { sid: _, ...rest } = ana({ sub: "agent:writer", by: "user:ana" })
  return rest
}

/** Without `signTicket`: a forger puts whatever they want in the header and in the fields. */
async function forge(change: object, header: object = {}, key = k1.secret) {
  const { iat, exp, ...rest } = ana()
  const times = { iat: iat / 1000, exp: exp / 1000 }
  const claims = { aud: AUDIENCE, ...rest, ...times, ...change }
  const full = {
    alg: "Ed25519",
    typ: "realtime-ticket+jwt",
    kid: "k1",
    ...header,
  }
  return new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
    .setProtectedHeader(full)
    .sign(await importJWK(key, "Ed25519"))
}

const verify = (token: string, jwks = JWKS) =>
  verifyTicket(token, jwks, AUDIENCE)
const seconds = (ms: number) => (Date.now() + ms) / 1000

describe("a valid ticket", () => {
  test("comes back the same, to the millisecond, with the key that signed it", async () => {
    const { sid: _, ...unsessioned } = ana()
    const all = [
      ...[ana(), ana({ level: "read" }), ana({ editor: 3 }), agent()],
      unsessioned,
    ]
    for (const claims of all)
      for (const { secret } of [k1, k2]) {
        const token = await signTicket(claims, secret, AUDIENCE)
        expect(await verify(token)).toEqual({ ...claims, kid: secret.kid })
      }
  })

  test("made by hand passes too", async () => {
    expect(await verify(await forge({}))).toMatchObject({ sub: "user:ana" })
  })
})

test("a ticket is valid for a room of any name, and only for that one", async () => {
  for (const room of ["room", "wiki:acme:42", "Team.2_a-b", "a:b:c:d"]) {
    const token = await signTicket(ana({ room }), k1.secret, AUDIENCE)
    expect((await verify(token))?.room).toBe(room)
  }
})

test("with more than one URL accepted, a ticket for any of them is valid", async () => {
  const local = ["http://localhost:8787", "http://127.0.0.1:8787"]
  const opens = async (audience: string, accepted: string | string[]) =>
    (await verifyTicket(
      await signTicket(ana(), k1.secret, audience),
      JWKS,
      accepted,
    )) !== null
  for (const audience of local) expect(await opens(audience, local)).toBe(true)
  for (const audience of ["http://localhost:8788", AUDIENCE, ""])
    expect(await opens(audience, local), audience).toBe(false)
  expect(await opens(AUDIENCE, [])).toBe(false)
  expect(await opens(AUDIENCE, "")).toBe(false)
})

describe("a ticket signed with a wrong field is refused", () => {
  test.each<[string, object]>([
    ["no jti", { jti: undefined }],
    ["a jti of 65 characters", { jti: "x".repeat(65) }],
    ["an empty person", { sub: "" }],
    ["a person that is not a string", { sub: { toString: "x" } }],
    ["neither a person nor an agent", { sub: "system:realtime" }],
    ["a person with a malformed session", { sid: "" }],
    ["a person with a session that is not a string", { sid: null }],
    ["a person acting for another", { by: "user:bruno" }],
    ["an agent acting for nobody", { sub: "agent:a", sid: undefined }],
    ["an agent with a session", { sub: "agent:a", by: "user:ana" }],
    [
      "an agent acting for an agent",
      { sub: "agent:a", by: "agent:b", sid: undefined },
    ],
    ["no name", { name: undefined }],
    ["a name of 201 characters", { name: "x".repeat(201) }],
    ["no room", { room: undefined }],
    ["a room that is not a string", { room: ["test:1"] }],
    ["a malformed room", { room: "test/1" }],
    ["a room of 129 characters", { room: "x".repeat(129) }],
    ["no level", { level: undefined }],
    ["an unknown level", { level: "admin" }],
    ["an editor that is not a number", { editor: "3" }],
    ["an editor that does not fit", { editor: 65_536 }],
    ["no exp", { exp: undefined }],
    ["exp as text", { exp: "2099-01-01" }],
    ["no iat", { iat: undefined }],
    ["iat as text", { iat: "now" }],
    ["expired", { iat: seconds(-61_000), exp: seconds(-1_000) }],
    ["from the future", { iat: seconds(30_000), exp: seconds(60_000) }],
    ["valid for more than 120 s", { iat: seconds(0), exp: seconds(121_000) }],
    ["times in ms", { iat: Date.now(), exp: Date.now() + 60_000 }],
    ["for another environment", { aud: "https://other.test" }],
    ["no environment", { aud: undefined }],
  ])("%s", async (_, change) => {
    expect(await verify(await forge(change))).toBeNull()
  })

  test("and at the limit of each one, it passes", async () => {
    const [iat, name] = [seconds(4_000), "x".repeat(200)]
    for (const change of [
      { name, jti: "x".repeat(64) },
      { room: "x".repeat(128) },
      { iat, exp: iat + 120 },
    ])
      expect(await verify(await forge(change))).not.toBeNull()
  })
})

describe("the key", () => {
  test("of a stranger does not open, even with the name of one of ours", async () => {
    for (const { secret } of [k1, stranger]) {
      const token = await signTicket(ana(), secret, AUDIENCE)
      expect((await verify(token)) !== null).toBe(secret === k1.secret)
    }
  })

  test("swapped in the header, absent or unknown does not open", async () => {
    const [only, { kid: _, ...nameless }] = [set(k1.open), k1.secret]
    for (const kid of ["k2", "k9", "", undefined])
      for (const jwks of [JWKS, only])
        expect(await verify(await forge({}, { kid }), jwks)).toBeNull()
    const unnamed = await signTicket(ana(), nameless, AUDIENCE)
    expect(await verify(unnamed, only)).toBeNull()
  })

  test("with another type of token, or with no signature, does not open", async () => {
    expect(await verify(await forge({}, { typ: "JWT" }))).toBeNull()
    expect(await verify(await forge({}, { typ: undefined }))).toBeNull()
    const { iat: _, exp: __, ...claims } = ana()
    const unsigned = new UnsecuredJWT({ ...claims, aud: AUDIENCE })
      .setIssuedAt()
      .setExpirationTime("60s")
      .encode()
    const [head, body] = (await forge({})).split(".")
    for (const token of ["", "a.b.c", unsigned, `${head}.${body}.`])
      expect(await verify(token), token).toBeNull()
  })

  test("once removed, stops opening and being accepted", async () => {
    const token = await signTicket(ana(), k1.secret, AUDIENCE)
    expect(await verify(token, set(k2.open))).toBeNull()
    expect(isAccepted(JWKS, "k1", "test:1")).toBe(true)
    for (const kid of ["k1", "", undefined])
      expect(isAccepted(set(k2.open), kid, "test:1")).toBe(false)
  })

  test("with `kinds` opens only rooms of those kinds, and the other one opens every room", async () => {
    const jwks = set({ ...k1.open, kinds: ["test"] }, k2.open)
    const opens = async (room: string, { secret }: typeof k1, keys = jwks) =>
      (await verify(
        await signTicket(ana({ room }), secret, AUDIENCE),
        keys,
      )) !== null
    expect(await opens("test:1", k1)).toBe(true)
    for (const room of [
      ...["wiki:acme:1", "room", "tes:1", "tests:1", "testing:test:1"],
      ...["TEST:1", "test.1", "test-1:a", "test_:1", "a:test:1"],
    ])
      expect(await opens(room, k1), room).toBe(false)
    expect(await opens("wiki:acme:1", k2)).toBe(true)
    const none = set({ ...k1.open, kinds: [] })
    expect(await opens("test:1", k1, none)).toBe(false)
    expect(isAccepted(jwks, "k1", "test:1")).toBe(true)
    expect(isAccepted(jwks, "k1", "wiki:acme:1")).toBe(false)
  })
})
