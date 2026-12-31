import type { Cell } from "../api/protocol.ts"
import { formatBytes, formatCount } from "../parts/format.ts"

// biome-ignore lint/suspicious/noControlCharactersInRegex: it is what tells a binary from a text.
const BINARY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/

/** The text in a blob, if it is text: the room keeps the messages that way. */
function textIn(hex: string): string | null {
  const bytes = hex.match(/../g)?.map((byte) => Number.parseInt(byte, 16)) ?? []
  // With `stream`, a character that the cut split in half is dropped.
  const text = new TextDecoder().decode(new Uint8Array(bytes), { stream: true })
  return text && !BINARY.test(text) ? text : null
}

/** Only the start of a binary: the rest would stretch the row and say nothing. */
const MAX_HEX = 128

export const shownOf = (hex: string): string =>
  textIn(hex) ?? hex.slice(0, MAX_HEX)

/** A SQL cell. One that was cut says how big it was. */
export function CellView({ cell }: { cell: Cell }) {
  if (cell === null) return <span className="text-faint-foreground">NULL</span>
  if (typeof cell === "number")
    return <span className="text-status-info-text tabular-nums">{cell}</span>
  if (typeof cell === "string") return cell
  const isText = cell.is === "text"
  const shown = isText ? cell.start : shownOf(cell.hex)
  const size = isText
    ? `… ${formatCount(cell.chars)} characters`
    : formatBytes(cell.bytes)
  return (
    <>
      {shown}{" "}
      <span className="whitespace-nowrap text-faint-foreground">{size}</span>
    </>
  )
}
