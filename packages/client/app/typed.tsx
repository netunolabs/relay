import type {
  AppEvent,
  AppPresence,
  EventInfo,
  Room,
  SharedValue,
} from "@netunolabs/relay-client"
import {
  type AppPerson,
  type OpenConversation,
  useConversation,
  useMe,
  usePeople,
  usePresence,
  useRoom,
  useRoomEvent,
  useRoomStatus,
} from "@netunolabs/relay-client/react"
import { useDoc } from "@netunolabs/relay-client/react/doc"
import type { Point } from "./register.ts"

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false
const same = <_Check extends true>() => {}

/** The `Register` types reach each hook, and a selector changes what the hook returns. */
export function Typed({ onTree }: { onTree(id: string): void }) {
  const room = useRoom()
  const { presence } = useMe()
  const cursors = usePresence("cursor")
  const blocks = usePresence("block")
  const names = usePeople((people) => people.map(({ name }) => name))
  const phase = useRoomStatus((status) => status.phase)
  const post = useConversation("general", (conversation) => conversation.post)
  const doc = useDoc((view) => view.doc)

  same<Same<typeof presence.cursor, Point | null>>()
  same<Same<typeof cursors, readonly SharedValue<Point | null>[]>>()
  same<Same<(typeof cursors)[number]["value"], Point>>()
  same<Same<(typeof blocks)[number]["value"], string>>()
  same<Same<typeof names, string[]>>()
  same<Same<typeof post, OpenConversation["post"]>>()
  phase satisfies "connecting" | "live" | "readonly" | "offline" | "closed"

  useRoomEvent((event, { from, isServer }) => {
    same<Same<typeof from, AppPerson | null>>()
    same<Same<typeof isServer, boolean>>()
    if (event.type === "tree-changed") onTree(event.id)
  })

  room.share({ cursor: { x: 1, y: 2 } })
  room.share({ block: "b1" })
  room.broadcast({ type: "tree-changed", id: "1" }, { to: ["user:ana"] })
  // @ts-expect-error the cursor is a point
  room.share({ cursor: 3 })
  // @ts-expect-error the app does not share this field
  room.share({ nothing: 1 })
  // @ts-expect-error the app does not have this event
  room.broadcast({ type: "nope" })
  // @ts-expect-error the app does not share this key
  usePresence("nothing")
  // @ts-expect-error the app does not share this field
  presence.nothing
  return [names, cursors, blocks, post, doc].length
}

/** Without React, the room also knows the app's types. */
export function listen(room: Room) {
  const { me, people } = room.get()
  same<Same<typeof me.presence, AppPresence>>()
  same<Same<typeof people, readonly AppPerson[]>>()
  return room.onEvent.add((event: AppEvent, info: EventInfo<AppPresence>) => {
    if (event.type === "wave") room.share({ block: info.from?.name })
  })
}
