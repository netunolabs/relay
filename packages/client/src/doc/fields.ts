import * as Y from "yjs"

/**
 * A room's document: one root per field. Yjs does not know the type of a root nobody here opened,
 * and here they all hold blocks.
 */
export class Fields extends Y.Doc {
  override get<T extends typeof Y.AbstractType<unknown>>(
    name: string,
    type = Y.XmlFragment as unknown as T,
  ): InstanceType<T> {
    return super.get(name, type)
  }
}

/** Each field this document knows, by name. */
export const fieldsOf = (doc: Y.Doc): [string, Y.XmlFragment][] =>
  [...doc.share.keys()].map((name) => [name, doc.getXmlFragment(name)])

/** Nobody planted anything in this field, or nothing is left in it. This does not create it. */
export const isBlank = (doc: Y.Doc, field: string): boolean =>
  !doc.share.has(field) || doc.getXmlFragment(field).length === 0
