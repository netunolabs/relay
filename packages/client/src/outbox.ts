import {
  charsOf,
  MAX_POST_CHARS,
  type Post,
  type PostFrame,
  type PostRefusal,
} from "@netunolabs/relay-contract"
import { keep } from "./presence.ts"
import type { SavedPost, SavedPosts } from "./saved-posts.ts"

/** `sending` goes by itself, now or on coming back. `unsent` only goes if the person asks. */
export type PostState = "sending" | "unsent" | "refused"

/** Why the room did not accept it. `malformed`: the connection dropped because of it. */
export type PostProblem = PostRefusal | "malformed"

/** A message the room has not confirmed yet. */
export interface OutgoingPost extends SavedPost {
  state: PostState
  /** False: it is only in this tab. Warn before closing. */
  isKept: boolean
  code?: PostProblem
}

/** `waiting`: the connection comes back by itself. `shut`: nobody can send anything here. */
export type Door = "open" | "waiting" | "shut"

// The room only remembers a message id for a few days: an older one, already saved, would enter
// again.
const MAX_AGE_MS = 7 * 86_400_000

/**
 * What is left to confirm. It goes one at a time: if a message makes the room close the connection,
 * only that one is not repeated.
 */
export class Outbox {
  posts: readonly OutgoingPost[] = []
  private door: Door = "shut"
  private flying: string | null = null
  private readonly send: (frame: Omit<PostFrame, "conversation">) => boolean
  private readonly saved: SavedPosts

  constructor(send: Outbox["send"], saved: SavedPosts) {
    this.send = send
    this.saved = saved
  }

  /** What another visit left comes back as `unsent`. */
  recall() {
    const known = new Set(this.posts.map((p) => p.id))
    const left = this.saved.all().filter((p) => !known.has(p.id))
    const state = "unsent" as const
    const old = left.map((p) => ({ ...p, state, isKept: true }))
    this.posts = keep(this.posts, [...old, ...this.posts])
  }

  /** Removes what is too old to try again, and returns it. */
  expire(): SavedPost[] {
    const oldest = Date.now() - MAX_AGE_MS
    const expired = this.posts.filter((p) => p.at < oldest)
    for (const { id } of expired) this.drop(id)
    return expired
  }

  /** Forgets everything in memory. What is kept in the browser stays. */
  clear() {
    this.door = "shut"
    this.flying = null
    this.posts = []
  }

  set(door: Door) {
    this.door = door
    this.flying = null
    this.posts = keep(
      this.posts,
      this.posts.map((p) => this.settled(p)),
    )
    this.next()
  }

  add(post: Post) {
    this.posts = [...this.posts, this.start({ ...post, at: Date.now() })]
    this.next()
  }

  retry(id: string) {
    this.change(id, ({ code: _, ...post }) => this.start(post))
    this.next()
  }

  /** It is saved, or the person gave up on it. */
  drop(id: string) {
    // Even one that is not in the list: it may come from another tab, which closed before knowing.
    this.saved.drop(id)
    this.posts = keep(
      this.posts,
      this.posts.filter((p) => p.id !== id),
    )
  }

  confirm(id: string) {
    this.drop(id)
    this.landed(id)
  }

  refuse(id: string, code: PostProblem) {
    this.change(id, (post) => ({ ...post, state: "refused", code }))
    this.landed(id)
  }

  /** The one on its way, if any. */
  get flight(): string | null {
    return this.flying
  }

  // A frame that is too big closes the connection for good: this one never leaves.
  private start(post: SavedPost): OutgoingPost {
    const isKept = this.saved.put(post)
    if (charsOf(post.parts) > MAX_POST_CHARS)
      return { ...post, isKept, state: "refused", code: "too_big" }
    const state = this.door === "shut" ? "unsent" : "sending"
    return { ...post, isKept, state }
  }

  // The browser may have room again: try once more on every change of the connection.
  private settled(post: OutgoingPost): OutgoingPost {
    const isKept = post.isKept || this.saved.put(post)
    const isLeft = this.door === "shut" && post.state === "sending"
    if (isKept === post.isKept && !isLeft) return post
    return { ...post, isKept, state: isLeft ? "unsent" : post.state }
  }

  private change(id: string, to: (post: OutgoingPost) => OutgoingPost) {
    this.posts = keep(
      this.posts,
      this.posts.map((p) => (p.id === id ? to(p) : p)),
    )
  }

  private landed(id: string) {
    if (this.flying === id) this.flying = null
    this.next()
  }

  private next(): void {
    if (this.door !== "open" || this.flying) return
    const post = this.posts.find((p) => p.state === "sending")
    if (!post) return
    const { id, parts, to } = post
    // Another tab discarded it, or learned first that the room saved it.
    if (post.isKept && !this.saved.has(id)) {
      this.drop(id)
      this.next()
      return
    }
    if (this.send({ t: "post", id, parts, ...(to.length ? { to } : {}) }))
      this.flying = id
  }
}
