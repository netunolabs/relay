import type { Schema } from "@tiptap/pm/model"
import { ySyncPluginKey } from "@tiptap/y-tiptap"
import * as Y from "yjs"

/**
 * Puts a text in each empty block the editor creates. Without it, two people who start one at the
 * same time create one each, and merging repeats characters.
 */
export function fillBlocks(fragment: Y.XmlFragment, schema: Schema) {
  const { doc } = fragment
  if (!doc) return () => {}
  const isHere = ({ _item }: Y.XmlFragment) =>
    _item ? Y.isParentOf(fragment, _item) : false
  const blanksIn = (parent: Y.XmlFragment, tr: Y.Transaction): Y.XmlElement[] =>
    parent.toArray().flatMap((kid) => {
      if (!(kid instanceof Y.XmlElement) || !kid._item) return []
      const { client, clock } = kid._item.id
      if (clock < (tr.beforeState.get(client) ?? 0)) return []
      if (kid.length) return blanksIn(kid, tr)
      return schema.nodes[kid.nodeName]?.inlineContent ? [kid] : []
    })
  const fill = (tr: Y.Transaction) => {
    if (tr.origin !== ySyncPluginKey) return
    const blanks = [...tr.changed.keys()].flatMap((type) =>
      type instanceof Y.XmlFragment && (type === fragment || isHere(type))
        ? blanksIn(type, tr)
        : [],
    )
    if (!blanks.length) return
    // With the same origin and the same mark, the history counts the two steps as one.
    doc.transact(({ meta }) => {
      meta.set("addToHistory", tr.meta.get("addToHistory"))
      for (const blank of blanks) blank.insert(0, [new Y.XmlText()])
    }, ySyncPluginKey)
  }
  doc.on("afterTransaction", fill)
  return () => doc.off("afterTransaction", fill)
}
