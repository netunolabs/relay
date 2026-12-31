import {
  type Block,
  type ConversationFrame,
  conversationBlock,
  type Message,
  type OpenRefusal,
  type Part,
  type Post,
  type PostFrame,
  postOf,
  type RetryFrame,
  type StopFrame,
  type Turn,
  type Waiting,
} from "@netunolabs/relay-contract"
import { extended } from "./answers.ts"
import type { AppPerson } from "./app-types.ts"
import type { BlockFrame } from "./frames.ts"
import { withLatest, withMessage, withOlder } from "./history.ts"
import { Outbox, type OutgoingPost, type PostProblem } from "./outbox.ts"
import { keep, type Person, peopleOf } from "./presence.ts"
import type { Room, RoomBlock } from "./room.ts"
import { SavedPosts } from "./saved-posts.ts"
import { type ClosedReason, isFinal, type SaveStatus } from "./status.ts"
import { type Handle, type Openable, State } from "./store.ts"

export interface ConversationView {
  /** The saved ones, in the order of the conversation. */
  messages: readonly Message[]
  /** What the agents are writing now. */
  answering: readonly Turn[]
  /**
   * The ones waiting for an agent, in the order of the conversation. One that waits for two agents
   * comes twice.
   */
  waiting: readonly Waiting[]
  /** What this person sent and is not in `messages` yet. */
  outgoing: readonly OutgoingPost[]
  /** The other people typing in this conversation. */
  typing: readonly AppPerson[]
  /** It has not opened yet in this visit. */
  isLoading: boolean
  /** Why it did not open. `not_found` and `disabled` are final; the others keep trying. */
  error: OpenRefusal | null
  /**
   * There are messages before the first one. Your API has them: fetch them and pass them to
   * `addOlder`.
   */
  hasOlder: boolean
}

export interface NewMessage {
  text?: string
  parts?: Part[]
  /** The agents it calls. */
  to?: string[]
  /**
   * Up to 64 letters, numbers, `_` or `-`. The same id is the same message: it never enters twice,
   * and it is sent again if the first try did not go out.
   */
  id?: string
}

// What is checked is what goes on the wire: a date, for example, only becomes text there.
function wired(post: object): Post | null {
  try {
    return postOf(JSON.parse(JSON.stringify(post)))
  } catch {
    return null
  }
}

/** A request that only makes sense now: without a connection, it is not sent. */
type Asking = Omit<StopFrame, "conversation"> | Omit<RetryFrame, "conversation">

const TYPING_IDLE_MS = 4_000
// A drop takes about 40 s to be noticed, and coming back can take longer.
const ASKED_MS = 120_000

/** A conversation of the room: the messages, the answers in progress and what is left to send. */
export class Conversation implements Openable<ConversationView>, RoomBlock {
  readonly id: string
  /** @internal */
  readonly block: Block
  /** @internal */
  readonly isStopped = false
  private readonly room: Room
  private readonly state: State<ConversationView>
  private readonly outbox: Outbox
  /**
   * The recent requests. The room does not confirm them: if the connection drops, they may be lost.
   */
  private asked: { frame: Asking; at: number }[] = []
  private messages: readonly Message[] = []
  private answering: readonly Turn[] = []
  private waiting: readonly Waiting[] = []
  private typing: readonly Person[] = []
  private error: OpenRefusal | null = null
  private isLoading = true
  /** What arrives now continues what is already here. */
  private isFresh = false
  /** The last frame that left here was a message. */
  private hasPosted = false
  private idle: ReturnType<typeof setTimeout> | undefined
  private leave: (() => void) | null = null

  /** @internal */
  constructor(room: Room, id: string) {
    this.room = room
    this.id = id
    this.block = conversationBlock(id)
    this.outbox = new Outbox(
      (frame) => this.send(frame),
      new SavedPosts(room.client.vault, room.id, id),
    )
    this.state = new State(this.view())
  }

  get = (): ConversationView => this.state.get()

  subscribe = (listener: () => void) => this.state.subscribe(listener)

  /** @internal */
  get save(): SaveStatus {
    const { posts } = this.outbox
    if (posts.some((p) => !p.isKept)) return "unsaved"
    if (!posts.some((p) => p.state === "sending")) return "saved"
    return this.room.canWrite ? "saving" : "local"
  }

  /** @internal */
  open() {
    const { room } = this
    this.outbox.recall()
    this.outbox.set("waiting")
    // The conversation holds the room open, even with no other component in it.
    const release = room.client.hold(room.id)
    const detach = room.attach(this)
    this.leave = () => {
      detach()
      release()
    }
    this.people()
  }

  /** @internal */
  close() {
    this.setTyping(false)
    this.leave?.()
    this.leave = null
    this.outbox.set("shut")
    this.isFresh = false
    this.isLoading = true
    this.error = null
    this.clearAnswers()
    this.typing = keep(this.typing, [])
    this.refresh()
  }

  /**
   * Sends a message and returns its id, which stays in `outgoing` until the room confirms it.
   * `null` if it is invalid: no parts, too many agents or a bad id.
   */
  post = ({ text, parts, to = [], id }: NewMessage): string | null => {
    const all = parts ?? [{ type: "text", text }]
    const post = wired({ id: id ?? crypto.randomUUID(), parts: all, to })
    if (!post) return null
    const known = this.outbox.posts.find((p) => p.id === post.id)
    if (!known) {
      this.setTyping(false)
      this.outbox.add(post)
    } else if (known.state !== "sending") this.outbox.retry(post.id)
    this.refresh()
    return post.id
  }

  /** Tries again one that is `unsent` or `refused`. The id is the same: it never enters twice. */
  retry = (id: string) => {
    this.outbox.retry(id)
    this.refresh()
  }

  discard = (id: string) => {
    this.outbox.drop(id)
    this.refresh()
  }

  /**
   * Stops an answer in progress, or takes a waiting message out of the queue, and says whether the
   * request was sent. A read-only person cannot.
   */
  stop = (id: string): boolean => this.ask({ t: "stop", id })

  /**
   * Asks again for an agent's last answer, if it did not end well, and says whether the request was
   * sent. If the queue is full, `onIssue` brings its id and `busy`.
   */
  askAgain = (id: string): boolean => this.ask({ t: "retry", id })

  /**
   * Joins an older page, from your API. False if it does not reach the first message here: the API
   * runs seconds behind the room, so ask again.
   */
  addOlder = (page: readonly Message[]): boolean => {
    const joined = withOlder(this.messages, page)
    if (!joined) return false
    this.messages = joined
    for (const message of page) this.landed(message)
    this.refresh()
    return true
  }

  /** Call it on every key: the notice goes out once, and disappears after 4 s without typing. */
  setTyping = (on: boolean) => {
    clearTimeout(this.idle)
    const { presence } = this.room
    if (on) {
      this.idle = setTimeout(() => this.setTyping(false), TYPING_IDLE_MS)
      presence.setKit({ typing: this.id })
    } else if (presence.typing === this.id) presence.setKit({ typing: null })
  }

  /** @internal */
  people() {
    const { peers, me } = this.room.presence
    const others = [...peers.values()].filter(
      ({ present, kit }) =>
        kit.typing === this.id && present.connection.id !== me,
    )
    this.typing = peopleOf(others, me, this.typing)
    this.refresh()
  }

  /** @internal */
  dropped() {
    this.isFresh = false
    this.outbox.set(this.room.isStopped ? "shut" : "waiting")
    this.refresh()
  }

  /** @internal */
  ended(reason: ClosedReason) {
    this.isFresh = false
    this.clearAnswers()
    // Whoever lost the room, or signed out, does not keep reading what was already loaded.
    if (reason === "not_found" || reason === "signed_out")
      this.messages = keep(this.messages, [])
    if (reason === "signed_out") this.outbox.clear()
    this.outbox.set("shut")
    this.refresh()
  }

  /** @internal */
  shut(code: OpenRefusal) {
    this.isFresh = false
    this.error = code
    if (isFinal(code)) {
      this.clearAnswers()
      this.messages = keep(this.messages, [])
      this.outbox.set("shut")
    } else this.outbox.set("waiting")
    this.isLoading = false
    this.refresh()
  }

  /** @internal */
  blamed() {
    const { flight } = this.outbox
    if (this.hasPosted && flight) this.refuse(flight, "malformed")
  }

  /** @internal */
  received(frame: BlockFrame) {
    switch (frame.t) {
      case "conversation":
        this.catchUp(frame)
        break
      case "posted":
        this.outbox.confirm(frame.id)
        break
      case "refused":
        if ("id" in frame) {
          this.asked = this.asked.filter((a) => a.frame.id !== frame.id)
          this.refuse(frame.id, frame.code)
        }
        break
      default:
        // Until the conversation opens again, this would continue something that is not here.
        if (this.isFresh) this.follow(frame)
    }
    this.refresh()
  }

  private follow(frame: BlockFrame) {
    switch (frame.t) {
      case "message":
        this.messages = withMessage(this.messages, frame.message)
        this.finish(frame.message.id)
        return this.landed(frame.message)
      case "answering":
        return this.begin(frame.turn)
      case "end":
        return this.finish(frame.id)
      case "waiting":
        this.waiting = keep(this.waiting, frame.waiting)
        return
      case "turn": {
        const answering = extended(this.answering, frame)
        if (answering) this.answering = answering
        else {
          this.isFresh = false
          this.room.reopen(this)
        }
      }
    }
  }

  private ask(frame: Asking): boolean {
    if (!this.room.canWrite || !this.isFresh || !this.send(frame)) return false
    const others = this.asked.filter(
      (a) => a.frame.t !== frame.t || a.frame.id !== frame.id,
    )
    this.asked = [...others, { frame, at: Date.now() }]
    return true
  }

  // The room ignores a repeat: stopping what has stopped, or asking again for what was already
  // asked.
  private repeat() {
    const oldest = Date.now() - ASKED_MS
    this.asked = this.asked.filter((a) => a.at >= oldest)
    if (this.room.canWrite) for (const { frame } of this.asked) this.send(frame)
  }

  private send(frame: Omit<PostFrame, "conversation"> | Asking) {
    const text = JSON.stringify({ ...frame, conversation: this.id })
    if (!this.room.sendAs(this, text)) return false
    this.hasPosted = frame.t === "post"
    return true
  }

  // Only on entering: until then the person still sees what they wrote, and by then the listeners
  // are in place.
  private expire() {
    for (const { id } of this.outbox.expire())
      this.tell({ id, code: "expired" })
  }

  private catchUp({ messages, answering, waiting = [] }: ConversationFrame) {
    this.isFresh = true
    this.isLoading = false
    this.error = null
    this.messages = withLatest(this.messages, messages)
    this.answering = answering
    this.waiting = keep(this.waiting, waiting)
    for (const message of messages) this.landed(message)
    this.expire()
    this.repeat()
    this.outbox.set(this.room.canWrite ? "open" : "shut")
  }

  // The same id from another person is not the message from here: the room refuses this one.
  private landed({ id, actor }: Message) {
    const { me, peers } = this.room.presence
    const own = peers.get(me ?? "")?.present.person
    if (own?.id === actor) this.outbox.confirm(id)
  }

  private refuse(id: string, code: PostProblem) {
    this.outbox.refuse(id, code)
    this.tell({ id, code })
  }

  /** @internal */
  tell(issue: { id: string; code: PostProblem | "expired" | "unsent" }) {
    this.room.onIssue.tell({
      source: "message",
      conversation: this.id,
      ...issue,
    })
  }

  // Sent again, it went back to an earlier point: the next pieces follow the `v` that came now.
  private begin(turn: Turn) {
    if (this.messages.some((m) => m.id === turn.id)) return
    const at = this.answering.findIndex((l) => l.id === turn.id)
    this.answering =
      at < 0 ? [...this.answering, turn] : this.answering.with(at, turn)
  }

  private finish(id: string) {
    this.answering = keep(
      this.answering,
      this.answering.filter((l) => l.id !== id),
    )
  }

  private clearAnswers() {
    this.asked = []
    this.answering = keep(this.answering, [])
    this.waiting = keep(this.waiting, [])
  }

  private view(): ConversationView {
    const { messages, answering, waiting, isLoading, error, outbox } = this
    const hasOlder = (messages[0]?.seq ?? 1) > 1
    const outgoing = outbox.posts
    return {
      messages,
      answering,
      waiting,
      outgoing,
      typing: this.typing as unknown as readonly AppPerson[],
      isLoading,
      error,
      hasOlder,
    }
  }

  private refresh() {
    this.state.set(this.view())
    this.room.refresh()
  }
}

/** A conversation of this room, one per tab. */
export const conversationIn = (room: Room, id: string): Handle<Conversation> =>
  room.handleOf(conversationBlock(id), () => new Conversation(room, id))

/**
 * Sends a message to a conversation, open on the screen or not, and holds it open until the room
 * saves it.
 */
export function postIn(
  room: Room,
  id: string,
  message: NewMessage,
): string | null {
  const handle = conversationIn(room, id)
  const { it } = handle
  let leave = () => {}
  let sent: string | null = null
  const settle = () => {
    const state = it.get().outgoing.find((p) => p.id === sent)?.state
    if (state === "sending") return
    leave()
    // With the conversation off the screen, nobody would see that the message waits for someone.
    if (sent && state === "unsent") it.tell({ id: sent, code: "unsent" })
  }
  leave = handle.subscribe(() => {
    if (sent) settle()
  })
  sent = it.post(message)
  settle()
  return sent
}
