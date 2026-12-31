import { createHash, timingSafeEqual } from "node:crypto"
import type { Block, Level, RelayHandler } from "@netunolabs/relay-server"
import type { Api } from "./api.ts"
import type { Fault, FaultAt } from "./faults.ts"
import { jsonOf } from "./json.ts"
import { refuse } from "./refuse.ts"
import type { Kept } from "./store.ts"
import type { TreeNode } from "./tree.ts"

const packed = ({ rows, clients, ...kept }: Kept) => ({
  ...kept,
  rows: [...rows.values()],
  clients: [...clients],
})

/** A `Map` does not survive JSON: it comes as a list. */
export const unpacked = ({
  rows,
  clients,
  ...kept
}: ReturnType<typeof packed>): Kept => ({
  ...kept,
  rows: new Map(rows.map((row) => [row.seq, row])),
  clients: new Map(clients),
})

/** Everything a scenario may ask for. What is not here does not exist. */
const callsOf = (api: Api) => ({
  now: () => api.access.now(),
  signIn: (person: string, name: string) => api.access.signIn(person, name),
  setLevel: (who: string, room: string, level: Level | null) =>
    api.access.set(who, room, level),
  levelOf: (who: string, room: string) => api.access.levelOf(who, room),

  block: async (room: string, block: Block) =>
    packed(await api.store.block(room, block)),
  // JSON turns a missing argument into `null`.
  messages: (
    room: string,
    conversation: string,
    before?: number | null,
    max?: number | null,
  ) =>
    api.store.getMessages(room, conversation, {
      before: before ?? undefined,
      max: max ?? undefined,
    }),
  goneAt: (room: string) => api.store.deletedAt(room),
  setAgents: (room: string, conversation: string, agents: string[]) =>
    api.store.setConversationAgents(room, conversation, agents),
  totals: (prefix: string) => api.store.totals(prefix),
  wipe: () => api.store.wipe(),

  tree: (workspace: string) => api.tree.list(workspace),
  addNode: (workspace: string, node: TreeNode) => api.addNode(workspace, node),
  renameNode: (workspace: string, id: string, name: string) =>
    api.renameNode(workspace, id, name),

  allow: (who: string, room: string, level: Level | null) =>
    api.allow(who, room, level),
  signOut: (session: string) => api.signOut(session),
  setConversationAgents: (
    room: string,
    conversation: string,
    agents: string[],
  ) => api.setConversationAgents(room, conversation, agents),
  erase: (room: string) => api.erase(room),
  eraseDoc: (room: string) => api.eraseDoc(room),
  eraseConversation: (room: string, conversation: string) =>
    api.eraseConversation(room, conversation),

  setFault: async (at: FaultAt, fault: Fault) => {
    api.faults.set(at, fault)
  },
  clearFaults: async () => api.faults.clear(),

  say: async (agent: string, word: string | null) => api.cast.say(agent, word),
  ended: async (agent: string) => api.cast.ended(agent),
  started: async (agent: string) => api.cast.started(agent),

  metrics: async (from: number, to: number) => {
    if (!api.meter) throw new Error("this API measures nothing")
    return api.meter.read(from, to)
  },
})

export type AdminCalls = ReturnType<typeof callsOf>

const digestOf = (text: string) => createHash("sha256").update(text).digest()

/** `POST /admin`, with `{ call, args }`: a scenario drives the API over HTTP. */
export function adminOf(api: Api, secret: string | undefined): RelayHandler {
  if (!secret) return async () => refuse("not_found")
  const calls = callsOf(api)
  const want = digestOf(`Bearer ${secret}`)
  return async (request) => {
    const got = digestOf(request.headers.get("authorization") ?? "")
    if (!timingSafeEqual(got, want)) return refuse("unauthenticated")
    const asked = ((await jsonOf(request)) ?? {}) as Record<string, unknown>
    const { call, args } = asked
    if (typeof call !== "string" || !Object.hasOwn(calls, call))
      return refuse("not_found")
    if (!Array.isArray(args)) return refuse("validation")
    const run = calls[call as keyof AdminCalls] as (
      ...args: unknown[]
    ) => Promise<unknown>
    try {
      return Response.json({ value: await run(...args) })
    } catch (e) {
      return Response.json({ message: String(e) }, { status: 500 })
    }
  }
}
