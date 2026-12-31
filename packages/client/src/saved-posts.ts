import { type Post, postOf } from "@netunolabs/relay-contract"
import type { Vault } from "./vault.ts"

export interface SavedPost extends Post {
  at: number
}

function read(text: string | null): SavedPost | null {
  try {
    const saved = JSON.parse(text ?? "null") as Record<string, unknown> | null
    const post = saved && postOf(saved)
    return post && { ...post, at: Number(saved.at) || 0 }
  } catch {
    return null
  }
}

/**
 * What this person sent and the room did not confirm, in this browser. One key per message: in a
 * single list, one tab would delete what another just kept.
 */
export class SavedPosts {
  private readonly prefix: string
  private readonly vault: Vault

  constructor(vault: Vault, room: string, conversation: string) {
    this.vault = vault
    this.prefix = `${vault.name(room, "post", conversation)}:`
  }

  /** Says whether it was kept. */
  put({ id, parts, to, at }: SavedPost): boolean {
    const text = JSON.stringify({ id, parts, to, at })
    return (
      this.vault.isOpen &&
      this.use((all) => all.setItem(this.prefix + id, text))
    )
  }

  /** False only when the browser answered and it is not there. */
  has(id: string): boolean {
    let found = true
    this.use((all) => {
      found = all.getItem(this.prefix + id) !== null
    })
    return found
  }

  drop(id: string) {
    this.use((all) => all.removeItem(this.prefix + id))
  }

  /** From oldest to newest. */
  all(): SavedPost[] {
    const posts: SavedPost[] = []
    if (!this.vault.isOpen) return posts
    this.use((all) => {
      for (const key of Object.keys(all)) {
        if (!key.startsWith(this.prefix)) continue
        const post = read(all.getItem(key))
        if (post) posts.push(post)
        else all.removeItem(key)
      }
    })
    return posts.sort((a, b) => a.at - b.at)
  }

  // In a browser that blocks it, or is full, even naming `localStorage` throws.
  private use(work: (all: Storage) => void): boolean {
    try {
      work(localStorage)
      return true
    } catch {
      return false
    }
  }
}
