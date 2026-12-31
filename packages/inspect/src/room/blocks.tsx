import type { Block } from "@netunolabs/relay-contract"
import { cn } from "cn"

import type { BlockRow, RoomRow } from "../api/protocol.ts"
import { formatBytes, formatCount, formatMs } from "../parts/format.ts"

/** A block as it is on disk and, after someone reads it, as the room has it. */
export interface BlockShown {
  block: Block
  bytes: number
  lines: number | null
  info: BlockRow | null
}

/** The ones on disk, and the ones that exist only in the memory of the room. */
export function blocksOf(
  row: Pick<RoomRow, "blocks">,
  info: readonly BlockRow[] | null,
): BlockShown[] {
  const known = new Map((info ?? []).map((it) => [it.block, it]))
  const kept = row.blocks.map(({ block, bytes, lines }) => ({
    ...{ block, lines, info: known.get(block) ?? null },
    bytes: known.get(block)?.bytes ?? bytes,
  }))
  const names = new Set(kept.map(({ block }) => block))
  const fresh = (info ?? [])
    .filter(({ block }) => !names.has(block))
    .map((it) => ({ block: it.block, bytes: it.bytes, lines: null, info: it }))
  return [...kept, ...fresh]
}

/** `Doc` for `doc`, and the name of a conversation. */
export const blockName = (block: Block): string =>
  block === "doc" ? "Doc" : block.slice("conversation:".length)

const BLOCKED = {
  full: "full: it only accepts what makes the doc smaller",
  day: "the room reached its daily limit",
}

/** What is wrong with a block, in a sentence, or nothing. */
function troubleOf({ stopped, doc, attempts, pending }: BlockRow) {
  if (stopped) return `Stopped delivering: ${stopped.detail}`
  if (doc?.blocked) return `Blocked: ${BLOCKED[doc.blocked]}`
  if (attempts && pending)
    return `Whoever keeps the room does not confirm. Attempts: ${attempts}`
  return null
}

function extraOf({ doc, conversation }: BlockRow): string | null {
  if (doc) {
    const { upto, sent } = doc.snapshot
    return `snapshot up to ${formatCount(upto)}, the last one delivered at ${formatCount(sent)}, editor ${doc.editor}`
  }
  if (!conversation) return null
  return `${conversation.turns} in progress, ${conversation.waiting} in the queue`
}

const number = "px-2 text-right tabular-nums"

function Row({
  shown,
  isLive,
  isOpen,
  onOpen,
}: {
  shown: BlockShown
  isLive: boolean
  isOpen: boolean
  onOpen: () => void
}) {
  const { block, bytes, lines, info } = shown
  const trouble = info && troubleOf(info)
  const extra = info && extraOf(info)
  const last = info ? info.seq : lines
  return (
    <tr
      className={cn(
        "relative border-b border-border-subtle align-baseline hover:bg-surface-recessed",
        isOpen &&
          "bg-state-active [--faint-foreground:var(--muted-foreground)] hover:bg-state-active",
      )}
    >
      <th scope="row" className="py-1.5 pr-2 pl-3 text-left font-normal">
        <button
          type="button"
          aria-pressed={isOpen}
          onClick={onOpen}
          className="font-medium outline-none after:absolute after:inset-0 focus-visible:after:inset-ring-2 focus-visible:after:inset-ring-ring"
        >
          {blockName(block)}
        </button>
        <span className="ml-2 font-mono text-[11px] text-faint-foreground">
          {block}
        </span>
        {trouble && (
          <span className="block text-[11px] text-status-danger-text [overflow-wrap:anywhere]">
            {trouble}
          </span>
        )}
        {extra && (
          <span className="block text-[11px] text-faint-foreground">
            {extra}
          </span>
        )}
      </th>
      <td className={number}>{last !== null && formatCount(last)}</td>
      {info && (
        <>
          <td className={number}>{formatCount(info.acked)}</td>
          <td
            className={cn(
              number,
              info.pending > 0 && "text-status-warning-text",
            )}
          >
            {formatCount(info.pending)}
          </td>
          <td className={number}>{info.age ? formatMs(info.age) : ""}</td>
          <td className={number}>{formatCount(info.members)}</td>
        </>
      )}
      {isLive && !info && <td colSpan={4} />}
      <td className={cn(number, "pr-3")}>{bytes > 0 && formatBytes(bytes)}</td>
    </tr>
  )
}

const HEAD = {
  disk: ["Entries", "Size"],
  live: ["Last", "Confirmed", "Pending", "Oldest", "Tabs", "Size"],
}

/** The blocks of the room. Before a read, only what the disk says. */
export function Blocks({
  blocks,
  isLive,
  opened,
  onOpen,
}: {
  blocks: readonly BlockShown[]
  isLive: boolean
  opened: Block | null
  onOpen: (block: Block) => void
}) {
  return (
    <div className="shrink-0 overflow-x-auto [scrollbar-width:thin]">
      <table className="w-full min-w-md text-xs">
        <thead>
          <tr className="border-b text-[11px] text-faint-foreground">
            <th scope="col" className="h-7 pl-3 text-left font-normal">
              Block
            </th>
            {(isLive ? HEAD.live : HEAD.disk).map((name) => (
              <th
                key={name}
                scope="col"
                className="px-2 text-right font-normal last:pr-3"
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {blocks.map((shown) => (
            <Row
              key={shown.block}
              shown={shown}
              isLive={isLive}
              isOpen={shown.block === opened}
              onOpen={() => onOpen(shown.block)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}
