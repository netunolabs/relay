import { fromBase64Url, toBase64Url } from "./bytes.ts"
import { isId } from "./names.ts"
import type { CallRefusal } from "./refusal.ts"
import { CALL_MS } from "./times.ts"
import { SUBPROTOCOL } from "./wire.ts"

/** The largest body each way: the largest edit to the relay, the largest snapshot to the API. */
export const MAX_CALL_BYTES = { room: 5_000_000, api: 12_000_000 } as const

const enc = new TextEncoder()

const hmacKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  )

function canonical(
  time: string,
  id: string,
  method: string,
  url: string,
  digest: string,
) {
  const { pathname, search } = new URL(url)
  return enc.encode(
    [SUBPROTOCOL, time, id, method, pathname + search, digest].join("\n"),
  )
}

const digestOf = async (body: Uint8Array<ArrayBuffer>) =>
  toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", body)))

// During a swap, `secrets` holds both, separated by a comma: the first one signs, and either is
// accepted.
const listOf = (secrets: string) =>
  secrets
    .split(",")
    .map((secret) => secret.trim())
    .filter(Boolean)

export async function signedHeaders(
  secrets: string,
  method: string,
  url: string,
  body = "",
): Promise<Record<string, string>> {
  const [secret] = listOf(secrets)
  if (!secret) throw new Error("no secret to sign the call with")
  const time = String(Date.now())
  const id = crypto.randomUUID()
  const digest = await digestOf(enc.encode(body))
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    canonical(time, id, method, url, digest),
  )
  return {
    "content-type": "application/json",
    "x-realtime-protocol": SUBPROTOCOL,
    "x-realtime-id": id,
    "x-realtime-time": time,
    "x-realtime-digest": digest,
    "x-realtime-signature": toBase64Url(new Uint8Array(signature)),
  }
}

async function isSigned(secrets: string, request: Request): Promise<boolean> {
  const header = (name: string) =>
    request.headers.get(`x-realtime-${name}`) ?? ""
  const [time, id, digest] = [header("time"), header("id"), header("digest")]
  if (!/^\d+$/.test(time) || !isId(id)) return false
  if (Math.abs(Date.now() - Number(time)) > CALL_MS) return false
  const { method, url } = request
  try {
    const signature = fromBase64Url(header("signature"))
    const text = canonical(time, id, method, url, digest)
    for (const secret of listOf(secrets)) {
      const key = await hmacKey(secret, "verify")
      if (await crypto.subtle.verify("HMAC", key, signature, text)) return true
    }
  } catch {}
  return false
}

// A request with no signature is only a stray visitor, not a relay of another version.
const isForeign = ({ headers }: Request): boolean =>
  headers.has("x-realtime-signature") &&
  headers.get("x-realtime-protocol") !== SUBPROTOCOL

async function readUpTo(
  request: Request,
  max: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.byteLength
    if (size > max) return null
    parts.push(part)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

export type Call =
  | { id: string; body: string; refused?: undefined }
  | { refused: CallRefusal }

/** The signature covers the hash of the body: an unsigned call is refused before its body is read. */
export async function readCall(
  secrets: string,
  request: Request,
  maxBytes: number,
): Promise<Call> {
  if (isForeign(request)) return { refused: "unsupported" }
  if (!(await isSigned(secrets, request))) return { refused: "unauthenticated" }
  const bytes = await readUpTo(request, maxBytes)
  if (!bytes) return { refused: "too_big" }
  if ((await digestOf(bytes)) !== request.headers.get("x-realtime-digest"))
    return { refused: "unauthenticated" }
  return {
    id: request.headers.get("x-realtime-id") as string,
    body: new TextDecoder().decode(bytes),
  }
}
