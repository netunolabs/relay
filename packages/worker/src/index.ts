import {
  Close,
  isBlock,
  isPast,
  isRoom,
  parseKick,
  personOf,
  SUBPROTOCOL,
} from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES, readCall } from "@netunolabs/relay-contract/calls"
import { type Admission, verifyTicket } from "@netunolabs/relay-contract/ticket"
import { configOf } from "./config.ts"
import type { Env } from "./env.ts"
import { kickAll, kickEverywhere } from "./kick.ts"
import { enter, enterBy } from "./people/people.ts"
import { Header } from "./room/door.ts"
import { refusal } from "./room/refusal.ts"
import { act, flawFor, isTest, modeOf, stubOf } from "./rooms.ts"
import { Telemetry } from "./telemetry.ts"

export { Archive } from "./archive/archive.ts"
export { Person } from "./people/person.ts"
export { Room } from "./room/room.ts"

const ACTIONS = new Set([
  ...["event", "state", "edit", "editor", "message", "agents", "history"],
  ...["presence", "people"],
  ...["resume", "erase", "info"],
])
const DEBUG = new Set(["abort", "expire", "archive"])
const PROTOCOL = /^realtime\.v\d{1,4}$/

/** What this room's archive has of a block, without waking the room. */
async function inspect(env: Env, room: string, block: unknown) {
  if (!isBlock(block)) return refusal("bad_request")
  if (modeOf(configOf(env), room) !== "embedded") return refusal("disabled")
  return Response.json(await stubOf(env, env.ARCHIVE, room).inspect(block))
}

const protocolsOf = (request: Request): string[] =>
  (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((s) => s.trim())

// The browser does not see the status of a refused upgrade: only a close code reaches it, and only
// with the protocol it offered.
function hangUp(request: Request, code: number, reason: string): Response {
  const [offered = ""] = protocolsOf(request)
  const protocol = PROTOCOL.test(offered) ? offered : SUBPROTOCOL
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.close(code, reason)
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "sec-websocket-protocol": protocol },
  })
}

type Refusal = [code: number, reason: string]

/** What can be refused without waking the room. */
async function check(
  request: Request,
  env: Env,
  room: string,
): Promise<Admission | Refusal> {
  const [protocol = "", token] = protocolsOf(request)
  if (protocol !== SUBPROTOCOL && PROTOCOL.test(protocol))
    return [Close.outdated, `this is ${SUBPROTOCOL}`]
  const config = configOf(env)
  if (config.flaw) return [Close.misconfigured, config.flaw]
  if (isTest(room) && !config.hasTestRooms)
    return [Close.forbidden, "test rooms are off"]
  const door = config.doorAt(new URL(request.url))
  const claims =
    isRoom(room) && protocol === SUBPROTOCOL && token
      ? await verifyTicket(token, config.ticketKeys, door.audiences)
      : null
  if (claims?.room !== room) return [Close.bad_ticket, "ticket"]
  const flaw = flawFor(config, room)
  if (flaw) return [Close.misconfigured, flaw]
  const origin = request.headers.get("origin")
  if (origin && !door.isAllowed(origin)) return [Close.forbidden, "origin"]
  // A spent ticket still has a good signature: repeated in a loop, it would reach the room every
  // time.
  const key = `${personOf(claims)} ${room}`
  const limited =
    env.ADMISSIONS && !(await env.ADMISSIONS.limit({ key })).success
  return limited ? [Close.limited, "too many attempts"] : claims
}

async function connect(
  request: Request,
  env: Env,
  room: string,
): Promise<Response> {
  if (request.headers.get("upgrade") !== "websocket")
    return new Response("websocket only", { status: 426 })
  const telemetry = new Telemetry(env, () => (isRoom(room) ? room : "unknown"))
  const refuse = ([code, reason]: Refusal) => {
    if (code === Close.misconfigured) telemetry.misconfigured(reason)
    telemetry.measure("admit", { outcome: reason })
    return hangUp(request, code, reason)
  }
  const claims = await check(request, env, room)
  if (Array.isArray(claims)) return refuse(claims)
  // Before the room: a kick from every room only reaches the rooms the index already has.
  const barred = await enter(env, telemetry, room, claims, claims.iat)
  if (barred === "revoked") return refuse([Close.kicked, barred])
  if (barred) return refuse([Close.unavailable, "index unavailable"])
  const { search } = new URL(request.url)
  const headers = {
    upgrade: "websocket",
    [Header.room]: room,
    [Header.claims]: encodeURIComponent(JSON.stringify(claims)),
  }
  try {
    const res = await stubOf(env, env.ROOM, room).fetch(
      new Request(`https://room/connect${search}`, { headers }),
    )
    const refused = res.headers.get(Header.refused)
    if (!refused) return res
    return hangUp(request, Number(refused.slice(0, 4)), refused.slice(5))
  } catch (e) {
    telemetry.unanswered("connect-failed", e)
    return refuse([Close.unavailable, "room unavailable"])
  }
}

function objectOf(body: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(body)
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// The root stays as it came: the zone's rule by IP compares the raw path, and `/%72ooms/` or
// `//rooms/` would reach the room without passing it.
function segments(path: string): string[] | null {
  const [, root = "", ...rest] = path.split("/")
  try {
    return [root, ...rest.map(decodeURIComponent)]
  } catch {
    return null
  }
}

async function internal(
  request: Request,
  env: Env,
  [first, room = "", action = ""]: string[],
): Promise<Response> {
  if (request.method !== "POST") return refusal("bad_method")
  const config = configOf(env)
  const telemetry = new Telemetry(env, () => (isRoom(room) ? room : "unknown"))
  const misconfigured = (name: string) => {
    telemetry.misconfigured(name)
    return refusal("misconfigured", { name })
  }
  const { internalSecret, hasTestRooms, debug } = config
  if (!internalSecret) return misconfigured(config.flaw ?? "INTERNAL_SECRET")
  const max = MAX_CALL_BYTES.room
  const call = await readCall(internalSecret, request, max)
  if (call.refused) return refusal(call.refused)
  const body = objectOf(call.body)
  if (!body) return refusal("bad_request")
  // Before any refusal: whoever deploys a new config checks here what would go down.
  if (first === "keys" && !room)
    return Response.json({ keys: config.kids, url: config.publicUrl })
  if (config.flaw === "JURISDICTION") return misconfigured(config.flaw)
  // With an invalid config too: it must be possible to kick whoever is already in a room.
  if (first === "kick" && !room) {
    const kick = parseKick(body)
    if (!kick) return refusal("bad_request")
    return kick.rooms
      ? kickAll(env, kick)
      : kickEverywhere(env, telemetry, kick)
  }
  if (config.flaw) return misconfigured(config.flaw)
  const isKnown = ACTIONS.has(action) || (debug && DEBUG.has(action))
  if (first !== "rooms" || !isRoom(room) || !isKnown)
    return refusal("not_found")
  if (isTest(room) && !hasTestRooms) return refusal("disabled")
  const flaw = flawFor(config, room)
  if (flaw) return misconfigured(flaw)
  if (action === "erase" && body.block === undefined && !isPast(body.at))
    return refusal("bad_request")
  const barred = await enterBy(env, telemetry, room, action, body)
  if (barred) return refusal(barred)
  try {
    if (action === "archive") return await inspect(env, room, body.block)
    return await act(env, room, action, call.body)
  } catch (e) {
    telemetry.unanswered("call-failed", e, { action })
    return refusal("unavailable")
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const { pathname } = url
    const { doorAt, version, release, mode, flaw, roomFlaw } = configOf(env)
    // A redirect would hide the wrong URL: the ticket would still travel in the clear before each
    // one. On a developer's machine, the relay itself is `http:`.
    if (url.protocol === "http:" && doorAt(url).isSecure)
      return new Response("https only", { status: 403 })
    const parts = segments(pathname)
    if (!parts) return new Response("bad path", { status: 400 })
    const [first, second, ...rest] = parts
    if (first === "rooms" && second && !rest.length)
      return connect(request, env, second)
    if (first === "internal" && parts.length <= 4)
      return internal(request, env, parts.slice(1))
    if (pathname === "/healthz")
      return Response.json({
        ...{ ok: true, version, release, mode },
        flaw: flaw ?? roomFlaw,
      })
    return new Response("not found", { status: 404 })
  },
} satisfies ExportedHandler<Env>
