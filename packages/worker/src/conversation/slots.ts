import type { Answer } from "./answer.ts"
import type { Call } from "./calls.ts"
import type { Conversation } from "./conversation.ts"

// Each answer is a paid call to a model, and an open connection in the room.
const MAX_TURNS = 10
const MAX_TURNS_OF_ONE = 3

/** What waits for a free agent, in the order of the conversation. */
export interface Next {
  calls: readonly [Call, ...Call[]]
  /** Since when the oldest one has been waiting. */
  at: number
}

export interface Opened {
  conversation: Conversation
  answer: Answer
}

/**
 * Opens the answers that fit in the room, from the oldest call to the newest. Someone at the
 * limit waits, and does not hold back what others asked the same agent.
 */
export function openNext(conversations: Conversation[]): Opened[] {
  const opened: Opened[] = []
  for (;;) {
    const people = conversations.flatMap((conversation) => conversation.people)
    if (people.length >= MAX_TURNS) return opened
    const hasSlot = (person: string) =>
      people.filter((p) => p === person).length < MAX_TURNS_OF_ONE
    const [oldest] = conversations
      .flatMap((conversation) =>
        conversation.next(hasSlot).map((next) => ({ conversation, ...next })),
      )
      .sort((a, b) => a.at - b.at)
    const answer = oldest?.conversation.open(oldest.calls)
    // No disk for one means none for the others: the next alarm tries again.
    if (!oldest || !answer) return opened
    opened.push({ conversation: oldest.conversation, answer })
  }
}
