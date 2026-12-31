import {
  type ConversationState,
  conversationBlock,
  DOC,
  type DocState,
  type PeopleState,
} from "@netunolabs/relay-contract"
import type { Relay } from "@netunolabs/relay-server"
import { conversationViewOf, docViewOf } from "../content.ts"
import type { Source } from "../protocol.ts"
import { notFound } from "../refused.ts"
import { infoOf, peopleOf, type RawInfo } from "../room-info.ts"

type Content = Pick<
  Source,
  "info" | "people" | "doc" | "conversation" | "history"
>

/** What only the room itself knows. Each question wakes it, on the live relay. */
export function contentOf(
  relay: Relay,
  isKnown: (room: string) => Promise<boolean>,
  hasHistory: boolean,
): Content {
  /** To ask a room that does not exist would create it. */
  const need = async (room: string) => {
    if (!(await isKnown(room)))
      throw notFound(`room ${room} is not in the metrics of this relay`)
  }
  const ask = async <T>(room: string, action: string, payload = {}) => {
    await need(room)
    return relay.room(room).ask<T>(action, payload)
  }
  return {
    async info(room) {
      return infoOf(await ask<RawInfo>(room, "info"), [])
    },
    async people(room) {
      return { people: peopleOf(await ask<PeopleState>(room, "people"), []) }
    },
    async doc(room) {
      return docViewOf(await ask<DocState>(room, "state", { block: DOC }))
    },
    async conversation(room, conversation) {
      const block = conversationBlock(conversation)
      return conversationViewOf(
        await ask<ConversationState>(room, "state", { block }),
      )
    },
    ...(hasHistory
      ? {
          async history(room, conversation, page) {
            await need(room)
            const kept = relay.room(room).conversation(conversation)
            return { messages: await kept.getMessages(page) }
          },
        }
      : {}),
  }
}
