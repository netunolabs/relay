import {
  type ConversationState,
  type DocState,
  fromBase64,
  isObject,
} from "@netunolabs/relay-contract"
import * as Y from "yjs"
import type { ConversationView, DocNode, DocView } from "./protocol.ts"

function textNodes(text: Y.XmlText): DocNode[] {
  const runs = text.toDelta() as { insert: unknown; attributes?: unknown }[]
  return runs.map(({ insert, attributes }) => {
    const marks = isObject(attributes) ? attributes : {}
    if (typeof insert === "string") return { text: insert, marks }
    return { tag: "?", attrs: isObject(insert) ? insert : {}, children: [] }
  })
}

function nodesOf(node: unknown): DocNode[] {
  if (node instanceof Y.XmlText) return textNodes(node)
  if (!(node instanceof Y.XmlElement)) return [{ text: `${node}`, marks: {} }]
  const attrs = node.getAttributes() as Record<string, unknown>
  const children = node.toArray().flatMap(nodesOf)
  return [{ tag: node.nodeName, attrs, children }]
}

/** The doc of a room, field by field, as Yjs has it. */
export function docViewOf({ seq, editor, data, text }: DocState): DocView {
  const doc = new Y.Doc()
  const bytes = fromBase64(data)
  try {
    Y.applyUpdate(doc, bytes)
    const fields = [...doc.share.keys()].map((field) => ({
      ...{ field, text: Object.hasOwn(text, field) ? `${text[field]}` : "" },
      nodes: doc.getXmlFragment(field).toArray().flatMap(nodesOf),
    }))
    return { seq, editor, bytes: bytes.byteLength, fields }
  } finally {
    doc.destroy()
  }
}

export const conversationViewOf = ({
  waiting = [],
  ...state
}: ConversationState): ConversationView => ({
  ...state,
  waiting,
})
