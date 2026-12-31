import { exportJWK, generateKeyPair, importJWK, type JWK } from "jose"
import { isPublicX, type TicketKey } from "./ticket.ts"

export interface KeyPair {
  publicJwk: TicketKey
  privateJwk: JWK
}

/** A new pair to sign tickets. The relay refuses a key without a `kid`. */
export async function newKey(kid: string, kinds?: string[]): Promise<KeyPair> {
  const pair = await generateKeyPair("Ed25519", { extractable: true })
  const { kty, crv, x, d } = await exportJWK(pair.privateKey)
  return {
    publicJwk: { kid, kty, crv, x, ...(kinds ? { kinds } : {}) },
    privateJwk: { kid, kty, crv, x, d },
  }
}

// A `kind` instead of `kinds` would open every room, and an `alg` with another name for Ed25519
// would let nobody in: an extra field is refused.
const FIELDS = new Set(["kid", "kty", "crv", "x", "kinds"])

const isKinds = (v: unknown) =>
  Array.isArray(v) && v.length > 0 && v.every((k) => typeof k === "string")

/** What is wrong with a public key, before it goes live, or null. */
export async function flawOf(key: TicketKey): Promise<string | null> {
  const { kid, kty, crv, x, d, kinds } = key
  if (!kid || typeof kid !== "string")
    return "a key without a kid, or with one that is not a string"
  if (d) return `key ${kid} includes the private part`
  if (kty !== "OKP" || crv !== "Ed25519") return `key ${kid} is not Ed25519`
  // In plain base64 the key still reads, and even so the Worker would refuse the whole list.
  if (!isPublicX(x))
    return `the \`x\` of key ${kid} is not 43 characters of base64url, without \`=\``
  const extra = Object.keys(key).find((field) => !FIELDS.has(field))
  if (extra)
    return `key ${kid} has a field that the relay does not use: ${extra}`
  if (kinds !== undefined && !isKinds(kinds))
    return `key ${kid} has a \`kinds\` that is not a list of kinds`
  const readable = await importJWK(key, "Ed25519").catch(() => null)
  return readable ? null : `key ${kid} cannot be read`
}
