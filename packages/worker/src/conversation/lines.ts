import { MAX_LINE_CHARS } from "@netunolabs/relay-contract"

export class LineTooLong extends Error {}

/**
 * The text of an answer, as it arrives. Whoever stops reading, for any reason, closes the
 * connection.
 */
export async function* piecesOf(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  heard: () => void,
): AsyncGenerator<string> {
  const reader = body.getReader()
  const hangUp = () => void reader.cancel().catch(() => {})
  signal.addEventListener("abort", hangUp)
  const text = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return
      heard()
      yield text.decode(value, { stream: true })
    }
  } finally {
    // Without waiting: the other side may never confirm.
    hangUp()
  }
}

/** The lines of an answer, as they arrive. */
export async function* linesOf(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  heard: () => void,
): AsyncGenerator<string> {
  let line = ""
  const grow = (piece: string) => {
    line += piece
    if (line.length > MAX_LINE_CHARS) throw new LineTooLong()
  }
  for await (const text of piecesOf(body, signal, heard))
    for (const [i, piece] of text.split("\n").entries()) {
      if (i) {
        if (line.trim()) yield line
        line = ""
      }
      grow(piece)
    }
  if (line.trim()) yield line
}
