"use client"

import { useEffect, useMemo } from "react"
import type { DocView, FieldView } from "../doc/session.ts"
import type { UnmergedText } from "../doc/unmerged.ts"
import { useDocSession } from "./use-doc-session.ts"
import { useStore } from "./use-store.ts"

export type { DocView, FieldView } from "../doc/session.ts"

/** The whole doc, with every field. Takes a selector: `useDoc(({ doc }) => doc)`. */
export function useDoc(): DocView
export function useDoc<T>(select: (view: DocView) => T): T
export function useDoc<T>(select?: (view: DocView) => T) {
  return useStore<DocView, DocView | T>(useDocSession(), (view) =>
    select ? select(view) : view,
  )
}

/** A field of the doc: whether the editor can be shown yet, and whether it can be written to. */
export function useDocField(field: string): FieldView {
  const session = useDocSession()
  const { it } = session
  useEffect(() => it.watchField(field), [it, field])
  return useStore(session, (view) => view.fields.get(field) ?? it.viewOf(field))
}

export interface UnmergedList {
  unmerged: readonly UnmergedText[]
  /** The person already used this unmerged text, or does not want it any more. */
  discard: (id: string) => Promise<void>
}

/**
 * What the person wrote that could not enter the doc by itself. With a field, only that field's.
 * With `null`, only what has no known field.
 */
export function useUnmergedText(field?: string | null): UnmergedList {
  const session = useDocSession()
  const all = useStore(session, (view) => view.unmerged)
  const unmerged = useMemo(
    () => (field === undefined ? all : all.filter((u) => u.field === field)),
    [all, field],
  )
  return { unmerged, discard: session.it.discard }
}
