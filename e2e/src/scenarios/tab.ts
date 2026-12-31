import type { Room } from "@netunolabs/relay-client"
import {
  CONVERSATION_QUERY,
  conversationBlock,
  DOC,
  readDoc,
} from "@netunolabs/relay-contract"
import { Guest } from "../../../packages/cli/src/cloud/smoke/guest.ts"
import { askTicket } from "../api/tickets.ts"
import type { Backstage } from "../backstage.ts"
import { codeOf, same } from "../steps.ts"
import { until } from "../watch.ts"

export const newRoom = () => `wiki:acme:${crypto.randomUUID()}`

/** A tab of someone signed in to an app: the API gives the ticket. */
export class Tab extends Guest {
  /** The session of this tab. The person signs in when someone needs the session. */
  readonly login: () => Promise<string>

  constructor(backstage: Backstage, name: string) {
    const person = `user:${name}`
    let session: Promise<string> | null = null
    const login = () => {
      session ??= backstage.access.signIn(person, name).catch((e) => {
        // Without this, one lost request would leave the tab out for good.
        session = null
        throw e
      })
      return session
    }
    super(name, async ({ room, signal }) => {
      const ask = { room, person, session: await login() }
      return askTicket(backstage.url, ask, signal)
    })
    this.login = login
  }
}

/** The other people this tab sees in the room. */
export const othersIn = (room: Room) =>
  room.get().people.filter(({ isMe }) => !isMe)

/** Empties the room, so that it comes back from what the API keeps. */
export const cool = (backstage: Backstage, room: string) =>
  until(
    async () =>
      (await backstage.relay.room(room).ask<{ expired: boolean }>("expire"))
        .expired,
    `${room} going cold`,
    { every: 100 },
  )

/** Crashes the room in the middle of its work, as a deploy does. A crashed room does not answer. */
export async function reboot(backstage: Backstage, room: string) {
  const answer = await codeOf(backstage.relay.room(room).ask("abort"))
  same(answer, "unavailable", `the crash of ${room}`)
}

/** The same, without ending any answer. The room checks it, at the moment it crashes. */
export const rebootSafely = (backstage: Backstage, room: string) =>
  until(
    async () => {
      const how = { resumable: true }
      const asked = backstage.relay.room(room).ask("abort", how)
      return (await codeOf(asked)) === "unavailable"
    },
    `the crash of ${room} with its answers marked`,
    { every: 5 },
  )

type Frame = Record<string, unknown>

/** The blocks that a connection already asks for in its URL. */
const dialed = (url: string | URL): string[] =>
  [...new URL(url).searchParams].flatMap(([name, value]) => {
    if (name === CONVERSATION_QUERY) return conversationBlock(value)
    return name === "doc" ? DOC : []
  })

/** Notes the connections opened from here on, and what goes out through them. */
export function wires() {
  const Real = globalThis.WebSocket
  const open = new Set<WebSocket>()
  const frames: Frame[] = []
  const asked: string[] = []
  globalThis.WebSocket = class extends Real {
    constructor(...wire: ConstructorParameters<typeof Real>) {
      super(...wire)
      asked.push(...dialed(wire[0]))
      open.add(this)
      this.addEventListener("close", () => open.delete(this))
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      const frame = typeof data === "string" && data.startsWith("{")
      if (frame) frames.push(JSON.parse(data) as Frame)
      if (data instanceof Uint8Array && readDoc(data)?.t === "open")
        asked.push(DOC)
      super.send(data)
    }
  }
  return {
    /** Cuts them all. */
    cut: () => {
      for (const ws of open) ws.close()
    },
    /** The frames of this kind that went out. */
    sent: (kind: string) => frames.filter(({ t }) => t === kind),
    /** The blocks that someone asked for, once per request. */
    asked: () => {
      const later = frames.filter(({ t }) => t === "open")
      return [...asked, ...later.map(({ block }) => String(block))].sort()
    },
    restore: () => {
      globalThis.WebSocket = Real
    },
  }
}
