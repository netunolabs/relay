import {
  type DocMessage,
  MAX_CATCH_UP_BYTES,
  openingOf,
} from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { DocFrameView } from "../protocol.ts"

const MAX_TEXT = 2_000
const MAX_ROWS = 200

const WHAT: [type: unknown, what: string][] = [
  [Y.ContentString, "characters"],
  [Y.ContentType, "an editor block"],
  [Y.ContentFormat, "formatting"],
  [Y.ContentDeleted, "already deleted"],
  [Y.ContentAny, "values"],
  [Y.ContentEmbed, "an object"],
  [Y.ContentBinary, "bytes"],
]

function whatIn(struct: Y.Item | Y.GC | Y.Skip): string {
  if (!(struct instanceof Y.Item)) return "a gap"
  const { content } = struct
  const known = WHAT.find(([type]) => content instanceof (type as never))
  return known ? known[1] : "something else"
}

function updateView(data: Uint8Array): DocFrameView["update"] {
  const { structs, ds } = Y.decodeUpdate(data)
  let text = ""
  for (const struct of structs) {
    if (text.length >= MAX_TEXT) break
    if (struct instanceof Y.Item && struct.content instanceof Y.ContentString)
      text += struct.content.str
  }
  const deleted = [...ds.clients.values()]
    .flat()
    .reduce((sum, { len }) => sum + len, 0)
  return {
    text: text.slice(0, MAX_TEXT),
    structs: structs.slice(0, MAX_ROWS).map((struct) => ({
      ...{ client: struct.id.client, clock: struct.id.clock },
      ...{ length: struct.length, what: whatIn(struct) },
    })),
    deleted,
  }
}

const vectorView = (data: Uint8Array): DocFrameView["vector"] =>
  data.byteLength
    ? [...Y.decodeStateVector(data)]
        .slice(0, MAX_ROWS)
        .map(([client, clock]) => ({ client, clock }))
    : []

/** What is in a binary frame of the doc. Throws if Yjs cannot read it. */
export function docViewOf(message: DocMessage): DocFrameView {
  const { t, n, data } = message
  if (data.byteLength > MAX_CATCH_UP_BYTES) throw new Error("too big to open")
  if (t === "saved") return { t, n }
  if (t === "ask") return { t, n, vector: vectorView(data) }
  if (t !== "open") return { t, n, update: updateView(data) }
  const opening = openingOf(message)
  if (!opening) throw new Error("an incomplete request")
  const { editor, vector } = opening
  return { t, n, editor, vector: vectorView(vector) }
}
