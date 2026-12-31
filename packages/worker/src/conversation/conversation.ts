import {
  type AnsweringFrame,
  type BlockState,
  type ConversationFrame,
  type ConversationState,
  charsOf,
  conversationBlock,
  type EndFrame,
  isPerson,
  MAX_ANSWER_CHARS,
  MAX_POST_CHARS,
  type Message,
  type MessageCall,
  type MessageFrame,
  namesOf,
  type Part,
  type Post,
  type PostedFrame,
  type PostRefusal,
  personOf,
  postOf,
  questionsOf,
  type RefusedFrame,
  type SavedMessage,
  type Turn,
  type TurnFrame,
  type TurnRequest,
  type Waiting,
  type WaitingFrame,
} from "@netunolabs/relay-contract"
import { Block, type BlockHost } from "../room/block.ts"
import { type Badge, Malformed } from "../room/door.ts"
import type { Author } from "../room/log.ts"
import { refusal } from "../room/refusal.ts"
import { causeOf } from "../telemetry.ts"
import { Answer } from "./answer.ts"
import { Answers } from "./answers.ts"
import { type Call, Calls, waitingOf } from "./calls.ts"
import type { Next } from "./slots.ts"
import { KIND, messageOf, Store, type Unfinished } from "./store.ts"
import { converse, type End, interrupted } from "./turn.ts"

const TTL_MS = 2 * 86_400_000
const HISTORY = 50
const MAX_OPENING_CHARS = 1_000_000
const MAX_REQUEST_BYTES = 4_000_000
const WRITE_AGAIN_MS = 1_000
const MAX_WAITING = 50

type Shown =
  | ConversationFrame
  | MessageFrame
  | AnsweringFrame
  | TurnFrame
  | EndFrame
  | WaitingFrame
  | PostedFrame
  | RefusedFrame

/** Who sends a message, and when the API confirmed that they could. */
interface Sender extends Author {
  iat: number
}

/** Who calls the agents, and when. */
interface Caller extends Sender {
  at: number
}

type Said = { seq: number; repeated?: true } | { code: PostRefusal }

// With a dot in the id, no client can send a message in the place of the answer.
const newTurn = () => `turn.${crypto.randomUUID()}`

/** Which messages an answer is for, and on whose behalf. */
function askedBy(calls: readonly [Call, ...Call[]]) {
  const [first] = calls
  const by = personOf(first)
  const answers = calls.map(({ id }) => id)
  return { by, replyTo: first.id, ...(answers.length > 1 ? { answers } : {}) }
}

const isSome = <T>(list: readonly T[]): list is readonly [T, ...T[]] =>
  list.length > 0

const isSilent = (parts: Part[]) =>
  parts.every((p) => p.type === "text" && !p.text.trim())

/** A conversation: the messages in order, and the agents' answers while they write. */
export class Conversation extends Block {
  readonly ttlMs = TTL_MS
  private readonly conversation: string
  private readonly store: Store
  private readonly calls: Calls
  private readonly answers: Answers
  /** The ones that every message from a person calls. */
  private agents: string[] = []
  /** The queue the screens have. */
  private shownQueue = "[]"

  constructor(host: BlockHost, conversation: string, n: number) {
    const { sql } = host
    const { conversationSyncMs, frameMs } = host.limits()
    super(host, conversationBlock(conversation), n, conversationSyncMs)
    this.conversation = conversation
    this.store = new Store(sql, n)
    this.calls = new Calls(sql, n)
    this.answers = new Answers(
      {
        show: (set, except) =>
          this.show({ t: "turn", conversation, set }, except),
        save: (answer) =>
          this.attempt(answer, () => this.store.save(answer.turn, answer.mark)),
      },
      frameMs,
    )
  }

  protected override import({ entries, ids = [], agents = [] }: BlockState) {
    if (agents.length) this.setAgents(agents)
    for (const [id, seq, actor] of ids) this.store.claim(id, seq, actor)
    for (const entry of entries) {
      this.log.insert(entry)
      const message = messageOf(entry)
      if (message) this.store.claim(message.id, message.seq, message.actor)
    }
  }

  // An answer in progress keeps the room in memory: if one is found on disk, the room crashed in
  // the middle of it.
  protected override restored() {
    this.agents = JSON.parse(this.notes.get("agents", "[]"))
    this.calls.refresh()
    const unfinished = this.store.unfinished()
    // Whoever stayed connected may have seen a queue from before the crash.
    if (unfinished.length || this.calls.waiting.length) this.shownQueue = ""
    for (const one of unfinished)
      try {
        this.recover(one)
      } catch (e) {
        // Throwing from here would lock the room. The row stays, and the next wake tries again.
        const lost = { turn: one.turn.id, error: causeOf(e) }
        this.host.telemetry.error("turn-lost", lost)
      }
  }

  // Without a mark, the API has no way to continue: the answer keeps what it already said.
  private recover({ turn, mark }: Unfinished) {
    const calls = this.calls.in(turn.id)
    if (isSome(calls)) Object.assign(turn, askedBy(calls))
    const answer = new Answer(turn, calls, mark)
    if (calls[0]?.revoked) return this.close(answer, interrupted("revoked"))
    if (!mark || !calls.length)
      return this.close(answer, interrupted("restart"))
    this.answers.add(answer)
    this.start(answer)
  }

  override get busy(): boolean {
    const { answers, calls } = this
    return super.busy || answers.size > 0 || calls.waiting.length > 0
  }

  /** Whether a crash now would end no answer: one that has a mark continues from it. */
  get isResumable(): boolean {
    return this.answers.list().every(({ mark }) => mark)
  }

  /** The person each answer in progress here acts for. */
  get people(): string[] {
    return this.answers.people
  }

  protected override forget() {
    this.answers.clear()
  }

  override clear() {
    super.clear()
    this.store.clear()
    this.calls.clear()
  }

  // It is recorded on the call: the door forgets whoever left before a long answer ends. A late
  // kick does not reach a newer permission.
  override cut(names: Set<string>, at: number) {
    const isRevoked = ({ agent, iat, ...who }: Call) =>
      iat <= at && ["*", agent, ...namesOf(who)].some((name) => names.has(name))
    const answers = this.answers.list()
    const waiting = this.calls.waiting.filter(isRevoked)
    const answering = answers.flatMap(({ calls }) => calls.filter(isRevoked))
    if (!waiting.length && !answering.length) return
    for (const call of answering) call.revoked = true
    for (const { calls, cut } of answers)
      if (calls[0]?.revoked) cut.abort(interrupted("revoked"))
    this.change(() => {
      this.calls.remove(waiting)
      this.calls.revoke(answering)
    })
  }

  /** Takes them out of the queue. The messages stay in the conversation. */
  private withdraw(calls: Call[]) {
    if (calls.length) this.change(() => this.calls.remove(calls))
  }

  // The queue in memory is the one on disk, also after a transaction rolls back.
  private change<T>(work: () => T): T {
    const done = this.atomically(work)
    this.calls.refresh()
    return done
  }

  protected override entered(ws: WebSocket, who: Badge) {
    const conversations = new Set([
      ...(who.conversations ?? []),
      this.conversation,
    ])
    this.host.remember(ws, { ...who, conversations: [...conversations] })
    // Whoever arrives gets the answer so far. A piece that has not gone out yet would go twice.
    this.answers.show(ws)
    const answers = this.answers.within(MAX_OPENING_CHARS - MAX_ANSWER_CHARS)
    const used = answers.reduce((sum, { chars }) => sum + chars, 0)
    const messages = this.history(MAX_OPENING_CHARS - used)
    const answering = answers.map((a) => a.turn)
    const { conversation } = this
    this.reply(ws, who, {
      t: "conversation",
      conversation,
      messages,
      answering,
      ...this.queue(),
    })
  }

  private queue(): { waiting?: Waiting[] } {
    const waiting = this.calls.waiting.map(waitingOf)
    return waiting.length ? { waiting } : {}
  }

  /** Shows everyone the queue, if it changed. */
  showQueue() {
    const { waiting = [] } = this.queue()
    const queue = JSON.stringify(waiting)
    if (queue === this.shownQueue) return
    this.shownQueue = queue
    this.show({ t: "waiting", conversation: this.conversation, waiting })
  }

  protected override left(ws: WebSocket, who: Badge) {
    const conversations = who.conversations?.filter(
      (conversation) => conversation !== this.conversation,
    )
    this.host.remember(ws, { ...who, conversations })
  }

  // The limit is in bytes, which are never fewer than the characters.
  private history(maxBytes: number, maxRows = HISTORY): Message[] {
    return this.log
      .last(maxRows, maxBytes)
      .flatMap((entry) => messageOf(entry) ?? [])
  }

  /**
   * The last messages the API does not have yet, before a number. `isWhole` says whether that
   * is all of them: if not, what comes right before is missing there too.
   */
  undelivered(max: number, before?: number) {
    const { log, outbox } = this
    const range = { after: outbox.acked, before }
    const entries = log.last(max, MAX_REQUEST_BYTES, range)
    const [first] = entries
    return {
      messages: entries.flatMap((entry) => messageOf(entry) ?? []),
      isWhole: !first || first.seq === outbox.acked + 1,
    }
  }

  private show(frame: Shown, except?: WebSocket) {
    this.broadcast(JSON.stringify(frame), except)
  }

  private reply(ws: WebSocket, who: Badge, frame: Shown) {
    this.host.send(ws, who, JSON.stringify(frame))
  }

  /** A message from someone who opened the conversation and can write. */
  received(ws: WebSocket, who: Badge, frame: Record<string, unknown>) {
    const { t, id } = frame
    if (t === "post") {
      const post = postOf(frame)
      if (!post) throw new Malformed("not a post")
      return this.answerTo(ws, who, post)
    }
    if (typeof id !== "string") throw new Malformed(`not a ${t}`)
    if (t === "retry") return this.retry(ws, who, id)
    const stopped: End = { status: "stopped", stoppedBy: who.sub }
    const answer = this.answers.get(id)
    if (answer) return answer.cut.abort(stopped)
    const waited = this.calls.waiting.filter((call) => call.id === id)
    this.withdraw(waited)
    if (waited.length) this.host.advance()
  }

  private retry(ws: WebSocket, who: Badge, id: string) {
    const calls = this.unanswered(id, who)
    if (!calls.length) return
    const code = this.whyNot([], calls.length)
    if (code)
      return this.reply(ws, who, { t: "refused", block: this.name, id, code })
    this.change(() => this.calls.add(calls))
    this.host.advance()
  }

  /** The questions of an answer that did not end well, if it is the agent's last one. */
  private unanswered(id: string, who: Sender): Call[] {
    const answer = this.messageAt(id)
    if (!answer?.status || answer.status === "done") return []
    const { actor: agent } = answer
    if (this.store.lastAnswerOf(agent) !== id) return []
    const caller = { ...who, at: Date.now() }
    const calls = questionsOf(answer).flatMap((question) => {
      const known = this.store.find(question)
      return known ? this.callOf(agent, known.seq, question, caller) : []
    })
    // Two people who ask at the same time ask only once.
    const asked = [
      ...this.calls.waiting,
      ...this.answers.list().flatMap((a) => a.calls),
    ]
    const isAsked = ({ seq }: Call) =>
      asked.some((c) => c.agent === agent && c.seq === seq)
    return calls.some(isAsked) ? [] : calls
  }

  private callOf(agent: string, seq: number, id: string, who: Caller): Call {
    const { sub, by, iat, at } = who
    const revoked = false
    return { agent, seq, id, sub, ...(by ? { by } : {}), iat, at, revoked }
  }

  private messageAt(id: string): Message | null {
    const known = this.store.find(id)
    if (!known) return null
    const [entry] = this.log.after(known.seq - 1, 1, Infinity)
    return entry?.seq === known.seq ? messageOf(entry) : null
  }

  private isFull(more: number): boolean {
    return more > 0 && this.calls.waiting.length + more > MAX_WAITING
  }

  /** The agents that every message from a person calls, from now on. */
  setAgents(agents: string[]) {
    this.notes.set("agents", JSON.stringify(agents))
    this.agents = agents
  }

  private answerTo(ws: WebSocket, who: Badge, post: Post) {
    const { conversation } = this
    const { id } = post
    const said = this.say(who, post)
    this.reply(
      ws,
      who,
      "code" in said
        ? { t: "refused", block: this.name, id, code: said.code }
        : { t: "posted", conversation, id, seq: said.seq },
    )
  }

  /** A message sent by the API. Whether it may call an agent is for the API to decide. */
  message(call: MessageCall): Response {
    const { actor: sub, by, iat, id, parts, to } = call
    const { host } = this
    const sender = { sub, ...(by ? { by } : {}), iat }
    const stale = host.isStale(sender, iat)
    if (stale) return refusal(stale)
    const isNew = !this.store.find(id)
    // If it is too big, it comes back with `too_big`, and does not use up the person's balance.
    const cost = Math.min(charsOf(parts), MAX_POST_CHARS)
    if (isNew && !host.charge(personOf(sender), cost)) return refusal("limited")
    try {
      const said = this.say(sender, { id, parts, to })
      return "code" in said ? refusal(said.code) : Response.json(said)
    } catch (e) {
      host.telemetry.error("write-failed", { error: causeOf(e) })
      return refusal("unavailable")
    }
  }

  /**
   * Saves, shows everyone and calls the agents: a busy one leaves it in the queue. The same id
   * is saved only once, and a repeat gets the number of the first.
   */
  private say(who: Sender, { id, parts, to: named }: Post): Said {
    const { conversation } = this
    const known = this.store.find(id)
    if (known)
      return known.actor === who.sub
        ? { seq: known.seq, repeated: true }
        : { code: "conflict" }
    const always = isPerson(who.sub) ? this.agents : []
    const to = [...new Set([...always, ...named])]
    const code = this.whyNot(parts, to.length)
    if (code) return { code }
    const asked = to.length ? { to } : {}
    const message = this.change(() => {
      const said = this.record(who, { id, parts, status: "done", ...asked })
      // One time for all: the clock may tick between two agents, and change who goes first.
      const caller = { ...who, at: Date.now() }
      const calls = to.map((agent) => this.callOf(agent, said.seq, id, caller))
      this.calls.add(calls)
      return said
    })
    // The queue goes before the message: a message never shows up with neither an answer nor a
    // wait.
    this.host.advance(() => {
      this.showQueue()
      this.show({ t: "message", conversation, message })
    })
    return { seq: message.seq }
  }

  private whyNot(parts: Part[], calls: number): PostRefusal | null {
    const chars = charsOf(parts)
    if (chars > MAX_POST_CHARS) return "too_big"
    if (this.isFull(calls)) return "busy"
    return this.host.dayIsFull(chars) ? "day" : null
  }

  /** What waits for each free agent, from whoever still has a slot. */
  next(hasSlot: (person: string) => boolean): Next[] {
    const free = this.calls.waiting.filter(
      (call) =>
        !this.answers.isAnswering(call.agent) && hasSlot(personOf(call)),
    )
    const groups = Map.groupBy(free, ({ agent }) => agent).values()
    return [...groups].flatMap((calls) =>
      isSome(calls)
        ? { calls, at: Math.min(...calls.map(({ at }) => at)) }
        : [],
    )
  }

  /** Joins all of these, which wait for the same agent, in one answer. */
  open(calls: Next["calls"]): Answer | null {
    const { telemetry } = this.host
    const [{ agent }] = calls
    const now = Date.now()
    const turn: Turn = {
      ...{ id: newTurn(), agent, ...askedBy(calls) },
      ...{ at: now, v: 0, parts: [] },
    }
    try {
      this.change(() => {
        this.calls.move(calls, turn.id)
        this.store.begin(turn)
      })
    } catch (e) {
      // They stay in the queue, on disk. The next alarm tries again.
      telemetry.error("write-failed", { turn: turn.id, error: causeOf(e) })
      return null
    }
    const answer = new Answer(turn, calls)
    this.answers.add(answer)
    const ms = now - Math.min(...calls.map(({ at }) => at))
    telemetry.measure("wait", { count: calls.length, ms })
    return answer
  }

  /** Shows that the agent started, and listens to what it says. */
  start(answer: Answer) {
    this.show({
      t: "answering",
      conversation: this.conversation,
      turn: answer.turn,
    })
    void this.run(answer)
  }

  private record({ sub, by }: Author, saved: SavedMessage): Message {
    const author = { sub, ...(by ? { by } : {}) }
    const seq = this.append(KIND, author, JSON.stringify(saved))
    this.store.claim(saved.id, seq, sub)
    // Whoever is in the room sees the same time that the API receives.
    const at = this.log.timeOf(seq)
    return { ...saved, seq, actor: sub, by: by ?? null, at }
  }

  /** The request to the API, with what it does not have yet. To continue, the mark is enough. */
  private requestOf(answer: Answer, after: string | null): TurnRequest {
    const { id: turn, agent, by, replyTo, answers } = answer.turn
    const rows = after === null ? this.newsFor(answer) : 1
    return {
      ...{ room: this.host.room(), conversation: this.conversation },
      ...{ turn, agent, by, replyTo },
      ...(answers ? { answers } : {}),
      messages: this.history(MAX_REQUEST_BYTES, rows),
      ...(after === null ? {} : { after }),
    }
  }

  // Never empty, and always with the questions the API does not have yet: one that waited can have
  // a lot of conversation after it.
  private newsFor({ calls }: Answer): number {
    const { acked, pending } = this.outbox
    const first = calls.find(({ seq }) => seq > acked)
    const sinceFirst = first ? this.log.seq - first.seq + 1 : 1
    return Math.max(sinceFirst, Math.min(HISTORY, pending))
  }

  private async run(answer: Answer) {
    const { turn, cut } = answer
    const { id, agent } = turn
    const { telemetry } = this.host
    const { turnMaxMs, turnQuietMs } = this.host.limits()
    let first: TurnRequest | null = null
    const end = await converse({
      cut,
      quietMs: turnQuietMs,
      maxMs: Math.max(0, turnMaxMs + turn.at - Date.now()),
      request: async (signal, after) => {
        // From the start, the body is always the same: what arrives during the wait belongs to the
        // next turn.
        const again = after === null ? first : null
        const request = again ?? this.requestOf(answer, after)
        if (after === null) first = request
        return await this.host.upstream().turn(request, signal)
      },
      say: (line) => {
        const fits = answer.say(line)
        this.answers.changed()
        return fits
      },
      replace: (parts) => answer.replace(parts),
      reach: (cursor) => {
        const isFirst = !answer.mark
        answer.reach(cursor)
        // On disk right away: the room can crash before the first save.
        if (isFirst) this.answers.save()
        else this.answers.changed()
      },
      marked: () => answer.mark?.cursor ?? null,
      resumed: () => {
        telemetry.info("turn-resumed", { turn: id, agent })
        if (answer.rewind())
          this.show({
            t: "answering",
            conversation: this.conversation,
            turn: answer.turn,
          })
      },
    })
    // Until the database saves the end, it stays in progress. If the conversation was deleted,
    // saving would bring the content back.
    const finish = () => this.close(answer, end)
    answer.warned = false
    while (this.answers.get(id) && !this.attempt(answer, finish))
      await scheduler.wait(WRITE_AGAIN_MS)
    this.host.advance()
  }

  // Logs once per answer: on every try, it would hide another room's error.
  private attempt(answer: Answer, write: () => void): boolean {
    try {
      write()
      return true
    } catch (e) {
      const failed = { turn: answer.turn.id, error: causeOf(e) }
      if (!answer.warned) this.host.telemetry.error("write-failed", failed)
      answer.warned = true
      return false
    }
  }

  private close({ turn, calls }: Answer, { status, reason, stoppedBy }: End) {
    const { id, agent, by, replyTo, answers, at, parts } = turn
    const { conversation } = this
    const silent = status === "done" && isSilent(parts)
    const asked = { replyTo, ...(answers ? { answers } : {}) }
    const saved = { id, parts, status, reason, ...asked, stoppedBy }
    // Whoever lost access takes only what they asked for: the calls of the others go back to the
    // queue.
    const isCut = status === "interrupted" && reason === "revoked"
    const back = isCut ? calls.filter((call) => !call.revoked) : []
    const message = this.change(() => {
      this.store.end(id)
      this.calls.remove(calls.filter((call) => !back.includes(call)))
      this.calls.move(back, null)
      return silent ? null : this.record({ sub: agent, by }, saved)
    })
    this.answers.remove(id)
    this.show(
      message
        ? { t: "message", conversation, message }
        : { t: "end", conversation, id },
    )
    const outcome = silent ? "silent" : (reason ?? status)
    const { telemetry } = this.host
    telemetry.measure("turn", { outcome, ms: Date.now() - at })
    if (status === "failed" || status === "interrupted")
      telemetry.warn("turn-failed", { turn: id, agent, status, reason })
  }

  override state(): ConversationState {
    return {
      seq: this.log.seq,
      messages: this.history(MAX_OPENING_CHARS),
      answering: this.answers.list().map((a) => a.turn),
      ...this.queue(),
    }
  }

  override info(): Record<string, unknown> {
    const { answers, calls } = this
    const waiting = calls.waiting.length
    return { ...super.info(), turns: answers.size, waiting }
  }
}
