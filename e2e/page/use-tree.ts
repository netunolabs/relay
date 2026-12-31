import { useRoomEvent } from "@netunolabs/relay-client/react"
import { useCallback, useEffect, useRef, useState } from "react"
import type { TreeNode } from "../src/api/tree.ts"
import { visit } from "./visit.ts"

const RETRY_MS = 1_000

async function ask(method: string, node?: Partial<TreeNode>) {
  const at = `/tree?${new URLSearchParams({ workspace: visit.workspace })}`
  const body = node ? { body: JSON.stringify(node) } : {}
  const res = await fetch(at, { method, ...body })
  if (!res.ok) throw new Error(`the tree answered ${res.status}`)
  return res.json()
}

/** The event only says that the tree changed, and a lost event never comes again: so each entry reads the tree too. */
export function useTree() {
  const [nodes, setNodes] = useState<readonly TreeNode[]>([])
  const turns = useRef({ asked: 0, shown: 0 })
  const again = useRef<ReturnType<typeof setTimeout>>(undefined)

  const read = useCallback(async () => {
    const all = turns.current
    const turn = ++all.asked
    clearTimeout(again.current)
    try {
      const next: TreeNode[] = await ask("GET")
      // Two reads can come back out of order, and the older one does not know the last change.
      if (turn < all.shown) return
      all.shown = turn
      setNodes(next)
    } catch {
      if (turn === all.asked) again.current = setTimeout(read, RETRY_MS)
    }
  }, [])

  useEffect(() => {
    const all = turns.current
    void read()
    return () => {
      // A read still under way stops being the last one, so its failure does not schedule another.
      all.asked++
      clearTimeout(again.current)
    }
  }, [read])
  useRoomEvent(
    (event) => {
      if (event.type === "tree-changed") void read()
    },
    { onEnter: read },
  )

  const add = (node: TreeNode) => ask("POST", node).then(read)
  const rename = (id: string, name: string) =>
    ask("PATCH", { id, name }).then(read)
  return { nodes, add, rename }
}

export type TreeView = ReturnType<typeof useTree>
