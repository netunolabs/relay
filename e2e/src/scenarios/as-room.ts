import {
  applyLine,
  type Block,
  conversationBlock,
  DOC,
  type LogEntry,
  type Part,
  type SyncBatch,
  type TurnLine,
  type TurnRequest,
  toBase64,
  turnLineOf,
} from "@netunolabs/relay-contract"
import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { messageOf } from "@netunolabs/relay-server"
import { HANDLER } from "../api/routes.ts"
import type { Backstage } from "../backstage.ts"
import { same } from "../steps.ts"
import { until } from "../watch.ts"

const json = (v: unknown) =>
  toBase64(new TextEncoder().encode(JSON.stringify(v)))

/** The state that the snapshot up to this entry carries. */
export const drawn = (upto: number) => json(`state ${upto}`)

/** An entry of the log with a message in it. */
export function said(
  seq: number,
  text: string,
  change: Partial<LogEntry> = {},
): LogEntry {
  const parts: Part[] = [{ type: "text", text }]
  return {
    ...{ seq, kind: "message", actor: "user:ana", by: null },
    ...{ at: 1_800_000_000_000 + seq, binds: null },
    data: json({ id: `m${seq}`, parts, status: "done" }),
    ...change,
  }
}

/** The entry in which the room closes an answer: the message has the id of the turn. */
export const stopped = (seq: number, turn: string): LogEntry =>
  said(seq, "", {
    ...{ actor: WRITER, by: "user:ana" },
    data: json({ id: turn, parts: [], status: "stopped" }),
  })

const CONVERSATION = "chat"

/** Who answers the `turn`. */
export const WRITER = "agent:writer"

/** Talks to the API as a block of a room would, without the relay in between. */
export class AsRoom {
  readonly room = `wiki:acme:${crypto.randomUUID()}`
  readonly block: Block
  private readonly backstage: Backstage

  constructor(backstage: Backstage, block: Block = DOC) {
    this.backstage = backstage
    this.block = block
  }

  static conversation(backstage: Backstage): AsRoom {
    return new AsRoom(backstage, conversationBlock(CONVERSATION))
  }

  messages() {
    return this.backstage.store.messages(this.room, CONVERSATION)
  }

  /** Puts messages of people in the conversation: by delivery or, where the relay keeps, by the room. */
  async fill(...entries: LogEntry[]) {
    const { mode, relay } = this.backstage
    if (mode === "api") return void (await this.sync(...entries))
    const conversation = relay.room(this.room).conversation(CONVERSATION)
    for (const { id, parts, actor } of entries.flatMap(
      (entry) => messageOf(entry) ?? [],
    )) {
      await conversation.post({ id, parts, actor, iat: Date.now() })
    }
    const isKept = async () => (await this.messages()).length === entries.length
    await until(isKept, "the save in the room", { every: 50 })
  }

  /** Tells the API, in a request to another agent, that this turn is already a message. */
  async tell(turn: string) {
    const messages = [stopped(3, turn), said(4, "hi")].flatMap(
      (entry) => messageOf(entry) ?? [],
    )
    await heard(await this.turn("", { agent: "agent:other", messages }))
  }

  /** Tells the same by delivery or, where that does not go through the API, by the next request. */
  async close(turn: string) {
    if (this.backstage.mode !== "api") return this.tell(turn)
    await this.sync(said(1, "hi"), stopped(2, turn))
  }

  kept() {
    return this.backstage.store.block(this.room, this.block)
  }

  get statePath(): string {
    const block = encodeURIComponent(this.block)
    return `rooms/${encodeURIComponent(this.room)}/state?block=${block}`
  }

  async call(
    method: "GET" | "POST",
    path: string,
    body?: string,
    {
      secret = this.backstage.callbackSecret,
      signal,
    }: { secret?: string; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const url = `${this.backstage.url}${HANDLER}/${path}`
    const headers = await signedHeaders(secret, method, url, body)
    return fetch(url, {
      ...{ method, headers },
      ...(body === undefined ? {} : { body }),
      ...(signal ? { signal } : {}),
    })
  }

  private post(path: string, payload: object, signal?: AbortSignal) {
    const body = JSON.stringify(payload)
    return this.call("POST", path, body, signal ? { signal } : {})
  }

  sync(...entries: LogEntry[]): Promise<Response> {
    const [from = 0, to = 0] = [entries[0]?.seq, entries.at(-1)?.seq]
    const { room, block } = this
    const batch: SyncBatch = { room, block, from, to, entries }
    return this.post("sync", batch)
  }

  snapshot(upto: number, version = false): Promise<Response> {
    const [data, text] = [drawn(upto), { default: `text ${upto}` }]
    const { room } = this
    return this.post("snapshot", { room, upto, data, text, editor: 1, version })
  }

  state(): Promise<Response> {
    return this.call("GET", this.statePath)
  }

  turn(
    text: string,
    change: Partial<TurnRequest> = {},
    signal?: AbortSignal,
  ): Promise<Response> {
    const { data, ...row } = said(1, text)
    const parts: Part[] = [{ type: "text", text }]
    const asked = { ...row, id: "m1", parts, status: "done" as const }
    const { messages = [asked] } = change
    const request: TurnRequest = {
      ...{
        room: this.room,
        conversation: CONVERSATION,
        turn: `turn.${crypto.randomUUID()}`,
      },
      ...{ agent: WRITER, by: "user:ana", messages },
      replyTo: messages.at(-1)?.id ?? "",
      ...change,
    }
    return this.post("turn", request, signal)
  }
}

const isMark = (line: TurnLine | null) => line?.type === "mark"

/** What an agent said, read as the room reads it. The first line only says that it heard. */
export async function heard(res: Response) {
  const [first, ...all] = (await res.text()).trim().split("\n").map(turnLineOf)
  same(first?.type, "ping", "the first line")
  const lines = all.filter((line) => !isMark(line))
  const parts = lines.reduce<Part[]>((all, line) => {
    const says = line?.type === "text" || line?.type === "data"
    return says ? applyLine(all, line) : all
  }, [])
  const types = lines.map((line) => line?.type ?? "broken")
  return { lines, parts, types, marks: all.filter(isMark).length }
}

/** Listens up to the mark number `count`, and hangs up midway in the answer. Returns the mark. */
export async function hangUpAt({ body }: Response, count: number) {
  const text = new TextDecoder()
  let said = ""
  for await (const piece of body as unknown as AsyncIterable<Uint8Array>) {
    said += text.decode(piece, { stream: true })
    const marks = said.split("\n").slice(0, -1).map(turnLineOf).filter(isMark)
    const mark = marks[count - 1]
    if (mark?.type === "mark") return mark.cursor
  }
  throw new Error(`the answer ended before mark ${count}`)
}
