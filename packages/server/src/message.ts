import {
  fromBase64,
  type LogEntry,
  type Message,
  type SavedMessage,
} from "@netunolabs/relay-contract"

/** The message in an entry of a conversation, or null if the entry is of another kind. */
export function messageOf(entry: LogEntry): Message | null {
  const { kind, seq, actor, by, at, data } = entry
  if (kind !== "message") return null
  const text = new TextDecoder().decode(fromBase64(data))
  return { ...(JSON.parse(text) as SavedMessage), seq, actor, by, at }
}
