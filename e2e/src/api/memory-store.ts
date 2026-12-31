import { memoryStore } from "@netunolabs/relay-server/memory"
import type { Store } from "./store.ts"

export function createMemoryStore(): Store {
  const memory = memoryStore()
  const turns = new Set<string>()
  return {
    ...memory,
    async claim(turn) {
      if (turns.has(turn)) return false
      turns.add(turn)
      return true
    },
    block: async (room, block) => memory.block(room, block),
    async totals(prefix) {
      return memory
        .blocks()
        .filter(({ room }) => room.startsWith(prefix))
        .map(({ room, block }) => {
          const { last, rows } = memory.block(room, block)
          return { room, block, last, rows: rows.size }
        })
    },
    async wipe() {
      memory.clear()
      turns.clear()
    },
  }
}
