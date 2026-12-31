import type { Block } from "@netunolabs/relay-contract"
import { IconFileText } from "@tabler/icons-react"

import { EmptyState } from "@/components/ui/empty-state"
import { api } from "../api/client.ts"
import type { ConversationView, DocView, RoomRow } from "../api/protocol.ts"
import { formatBytes, formatMany, whenSaid } from "../parts/format.ts"
import { Failed, Loading } from "../parts/notes.tsx"
import { useAddress } from "../state/address.ts"
import { type Asked, useAsk } from "../state/ask.ts"
import { useIsCloud, useLive } from "../state/react.ts"
import { type BlockShown, Blocks, blocksOf } from "./blocks.tsx"
import { Conversation } from "./conversation.tsx"
import { Doc } from "./doc.tsx"
import { useWake, WakeBar, WakeNotice } from "./wake.tsx"

type Shown = { doc: DocView } | { conversation: string; view: ConversationView }

const conversationOf = (block: Block): string =>
  block.slice("conversation:".length)

async function contentOf(room: string, block: Block, signal: AbortSignal) {
  if (block === "doc") return { doc: await api.doc(room, signal) }
  const conversation = conversationOf(block)
  return {
    conversation,
    view: await api.conversation(room, conversation, signal),
  }
}

function Opened({ room, read }: { room: string; read: Asked<Shown> }) {
  const hasHistory = useLive(({ status }) => status?.mode === "embedded")
  const { data, error, again } = read
  if (!data)
    return error ? <Failed error={error} onRetry={again} /> : <Loading />
  return "doc" in data ? (
    <Doc doc={data.doc} />
  ) : (
    <Conversation key={data.conversation} {...{ room, hasHistory, ...data }} />
  )
}

/** A doc that the room has not loaded yet, and so does not report. */
const TEXT: BlockShown = { block: "doc", bytes: 0, lines: null, info: null }

/** Why the list of blocks is empty, when that does not mean that the room keeps nothing. */
function useUnsaid(): string | null {
  const mode = useLive(({ status }) => status?.mode)
  const isCloud = useIsCloud()
  if (mode === "none") return null
  if (isCloud) return "The cloud does not say what the room keeps."
  return mode === "api"
    ? "Your API keeps this room, and there is nothing of it on this computer."
    : null
}

/** The blocks of the room and, if someone asks, what is inside one of them. */
export function Content({ row }: { row: RoomRow }) {
  const { room, heat } = row
  const { place, adjust } = useAddress()
  const unsaid = useUnsaid()
  const { isAsked, ask } = useWake(room, "content", heat)
  const info = useAsk(isAsked ? `info ${room}` : null, (signal) =>
    api.info(room, signal),
  )
  const known = blocksOf(row, info.data?.blocks ?? null)
  // The room only reports what it has loaded: ask for the doc anyway.
  const isUntold = !known.length && info.data !== null && unsaid !== null
  const blocks = isUntold ? [TEXT] : known
  const opened =
    blocks.find(({ block }) => block === place.block) ?? blocks[0] ?? null
  const key = isAsked && opened ? `content ${room} ${opened.block}` : null
  const read = useAsk<Shown>(key, (signal) =>
    contentOf(room, opened?.block ?? "doc", signal),
  )
  if (!known.length && unsaid === null) return <NoBlocks />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isAsked ? (
        <WakeBar room={room} what="the content" reads={[info, read]} />
      ) : (
        <WakeNotice what="the content" heat={heat} onAsk={ask} />
      )}
      {info.error && !info.data ? (
        <Failed error={info.error} onRetry={info.again} />
      ) : (
        blocks.length > 0 && (
          <Blocks
            blocks={blocks}
            isLive={info.data !== null}
            opened={opened?.block ?? null}
            onOpen={(block) => adjust({ block })}
          />
        )
      )}
      {info.data && (
        <p className="border-b px-3 py-1.5 text-[11px] text-faint-foreground tabular-nums">
          Woke {whenSaid(info.data.bootedAt)}, version {info.data.version},{" "}
          {formatMany(info.data.connections, "connection", "connections")}
          {info.data.lingering > 0 &&
            ` and ${formatMany(info.data.lingering, "that has not left yet", "that have not left yet")}`}
          , {formatBytes(info.data.bytes)} on disk
        </p>
      )}
      {isUntold && (
        <p className="border-b px-3 py-1.5 text-[11px] text-faint-foreground">
          The room only reports the blocks that someone already opened. A
          conversation shows up here when someone opens it.
        </p>
      )}
      {isAsked && (info.data || !info.error) && (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 [scrollbar-width:thin]">
          <Opened key={opened?.block} room={room} read={read} />
        </div>
      )}
      {!isAsked && (
        <p className="px-3 py-3 text-xs text-faint-foreground">
          {known.length
            ? "This is what is on disk. Only the room knows the current doc and messages, and what is still to deliver."
            : `${unsaid} Only the room itself can tell.`}
        </p>
      )}
    </div>
  )
}

function NoBlocks() {
  return (
    <EmptyState
      icon={<IconFileText stroke={1.5} />}
      title="This room keeps nothing"
      description="It only has presence and events. A doc or a conversation shows up here when someone opens it."
    />
  )
}
