import {
  createLocalJWKSet,
  importJWK,
  type JWK,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from "jose"
import { isEditor } from "./doc.ts"
import { isAgent, isId, isPerson, isRoom, kindOf, MAX_NAME } from "./names.ts"
import { CLOCK_SKEW_MS, MAX_TICKET_MS } from "./times.ts"
import type { Level } from "./wire.ts"

/** Times here are in ms. In the JWT they go in seconds with a fraction, as NumericDate asks. */
export interface Claims {
  jti: string
  sub: string
  name: string
  by?: string
  /** The session of a person. Without it, only a `kick` by session does not reach them. */
  sid?: string
  room: string
  level: Level
  /**
   * The highest editor version that exists. Without it, what the browser says counts, and a false one
   * locks the doc for everyone else.
   */
  editor?: number
  iat: number
  exp: number
}

/** The key comes in with the person: when it goes away, whoever entered with it leaves too. */
export type Admission = Claims & { kid: string }

const TICKET_TYPE = "realtime-ticket+jwt"
const PUBLIC_X = /^[A-Za-z0-9_-]{43}$/

/** The 32 bytes of an Ed25519 public key, in base64url. */
export const isPublicX = (x: unknown): x is string =>
  typeof x === "string" && PUBLIC_X.test(x)

const ms = (seconds: unknown) =>
  typeof seconds === "number" ? Math.round(seconds * 1000) : Number.NaN

// An agent always acts for someone: without that, a kick of the person would not find it.
function identified(sub: unknown, by: unknown, sid: unknown): boolean {
  if (isPerson(sub)) return by === undefined && (sid === undefined || isId(sid))
  return isAgent(sub) && isPerson(by) && sid === undefined
}

function claimsOf(p: JWTPayload): Claims | null {
  const { jti, sub, name, by, sid, room, level, editor } = p
  const iat = ms(p.iat)
  const exp = ms(p.exp)
  if (!isId(jti) || !identified(sub, by, sid) || !isRoom(room)) return null
  if (typeof name !== "string" || name.length > MAX_NAME) return null
  if (level !== "read" && level !== "write") return null
  if (editor !== undefined && !isEditor(editor)) return null
  if (!(iat < exp && exp - iat <= MAX_TICKET_MS)) return null
  if (iat > Date.now() + CLOCK_SKEW_MS) return null
  return {
    jti,
    sub: sub as string,
    name,
    ...(by === undefined ? {} : { by: by as string }),
    ...(sid === undefined ? {} : { sid: sid as string }),
    room,
    level,
    ...(editor === undefined ? {} : { editor }),
    iat,
    exp,
  }
}

const privateKeys = new Map<string, ReturnType<typeof importJWK>>()

function imported(jwk: JWK) {
  const id = `${jwk.kid}.${jwk.x}`
  const key = privateKeys.get(id) ?? importJWK(jwk, "Ed25519")
  privateKeys.set(id, key)
  return key
}

export async function signTicket(
  claims: Claims,
  privateJwk: JWK,
  audience: string,
): Promise<string> {
  const { iat, exp, ...rest } = claims
  return new SignJWT({
    ...rest,
    aud: audience,
    iat: iat / 1000,
    exp: exp / 1000,
  })
    .setProtectedHeader({
      alg: "Ed25519",
      typ: TICKET_TYPE,
      ...(privateJwk.kid ? { kid: privateJwk.kid } : {}),
    })
    .sign(await imported(privateJwk))
}

/** A key with `kinds` opens only rooms of those kinds. The key that checks the deploy is one. */
export type TicketKey = JWK & { kinds?: string[] }

interface Keys {
  find: ReturnType<typeof createLocalJWKSet>
  byId: Map<string | undefined, TicketKey>
}

const parsed = new Map<string, Keys>()

function keysOf(jwks: string): Keys {
  const known = parsed.get(jwks)
  if (known) return known
  const set = JSON.parse(jwks) as { keys: TicketKey[] }
  const named = set.keys.filter((k) => k.kid)
  const byId = new Map(named.map((k) => [k.kid, k]))
  const keys = { find: createLocalJWKSet(set), byId }
  parsed.set(jwks, keys)
  return keys
}

/** Whether someone who enters this room with this key can still be in it. */
export function isAccepted(
  jwks: string,
  kid: string | undefined,
  room: string,
): boolean {
  const key = keysOf(jwks).byId.get(kid)
  return key !== undefined && (key.kinds?.includes(kindOf(room)) ?? true)
}

// `jose` accepts an `iat` in the future and does not limit how long a ticket lives: `claimsOf` checks both.
export async function verifyTicket(
  token: string,
  jwks: string,
  audience: string | string[],
): Promise<Admission | null> {
  const { find } = keysOf(jwks)
  try {
    const { payload, protectedHeader } = await jwtVerify(token, find, {
      algorithms: ["Ed25519"],
      typ: TICKET_TYPE,
      audience,
      requiredClaims: ["exp"],
    })
    const claims = claimsOf(payload)
    const { kid } = protectedHeader
    return claims && kid && isAccepted(jwks, kid, claims.room)
      ? { ...claims, kid }
      : null
  } catch {
    return null
  }
}
