import {
  type Block,
  DOC,
  isBlock,
  isObject,
  type PeopleState,
} from "@netunolabs/relay-contract"
import type { BlockRow, LineRow, PersonRow, RoomInfo } from "./protocol.ts"

type Fields = Record<string, unknown>

/** What the `info` action of a room answers. */
export interface RawInfo extends Omit<RoomInfo, "blocks"> {
  blocks: Record<string, Fields>
}

type Known = Omit<BlockRow, "block" | "bytes" | "doc" | "conversation">

function rowOf(block: Block, info: Fields, bytes: number): BlockRow {
  const { loaded, members, seq, acked, pending, age, attempts, stopped } =
    info as unknown as Known
  const { editor, blocked, snapshot, turns, waiting } = info
  const own =
    block === DOC
      ? { doc: { editor, blocked, snapshot } as BlockRow["doc"] }
      : { conversation: { turns, waiting } as BlockRow["conversation"] }
  return {
    ...{ block, loaded, members, seq, acked, pending, age, attempts, stopped },
    ...{ bytes, ...own },
  }
}

/** Adds to what the room says how much disk each block takes. */
export function infoOf(
  raw: RawInfo,
  sizes: { block: Block; bytes: number }[],
): RoomInfo {
  const { room, mode, version, bootedAt, connections, lingering, bytes } = raw
  const blocks = Object.entries(raw.blocks).flatMap(([block, info]) => {
    if (!isBlock(block) || !isObject(info)) return []
    const size = sizes.find((one) => one.block === block)
    return [rowOf(block, info, size?.bytes ?? 0)]
  })
  return {
    ...{ room, mode, version, bootedAt, connections, lingering, bytes },
    blocks,
  }
}

/** Adds to each person the tab they came in through. */
export const peopleOf = (
  { people }: PeopleState,
  lines: LineRow[],
): PersonRow[] =>
  people.map((here) => {
    const line = lines.find(({ connection }) => connection === here.id)
    return { ...here, line: line?.id ?? null, ticket: line?.ticket ?? null }
  })
