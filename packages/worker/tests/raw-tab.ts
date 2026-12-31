import {
  type Block,
  conversationBlock,
  type DocMessage,
  type LogEntry,
  MARK,
  packOpen,
  readDoc,
  toBase64,
  toBase64Url,
} from "@netunolabs/relay-contract"
import type { Claims } from "@netunolabs/relay-contract/ticket"
import { Tab, text } from "./conversation-peer.ts"
import { dial, type FakeApi, ticket, until } from "./harness.ts"

const NOTHING = new Uint8Array()

/** The request of a tab that has nothing of the doc yet. */
export const opening = (n = 1) => packOpen({ n, editor: 0, vector: NOTHING })
export const DOC_QUERY = `doc=${toBase64Url(opening())}`

/**
 * A raw connection: also keeps the binaries, and only proves that it read when the test lets it.
 */
export class RawTab extends Tab {
  readonly binary: DocMessage[] = []
  /** How many characters have arrived in the text frames. */
  received = 0
  reads = true
  private readonly marks: string[] = []

  /** `query` is what it already opens in the URL. */
  static async enter(
    name: string,
    actor: string,
    query = "",
    claims: Partial<Claims> = {},
  ): Promise<RawTab> {
    const token = await ticket(name, actor, claims)
    const ws = await dial(name, token, undefined, query && `?${query}`)
    ws.binaryType = "arraybuffer"
    const tab = new RawTab(ws)
    await until(() => tab.closed || tab.of("init").length, "opened")
    return tab
  }

  open(conversation: string) {
    this.send({ t: "open", block: conversationBlock(conversation) })
  }

  close(block: Block) {
    this.send({ t: "close", block })
  }

  post(conversation: string, said: string, id: string = crypto.randomUUID()) {
    this.send({ t: "post", conversation, id, parts: text(said) })
    return id
  }

  /** Which conversations it received the opening of, in order. */
  get opened(): unknown[] {
    return this.of("conversation").map((f) => f.conversation)
  }

  shut(block: Block) {
    return this.of("shut").find((f) => f.block === block)
  }

  /** Returns the marks it held, and starts reading. */
  catchUp() {
    this.reads = true
    for (const mark of this.marks.splice(0)) this.ws.send(mark)
  }

  /** The room has already handled everything this connection sent up to here. */
  async settled() {
    const id = crypto.randomUUID()
    this.send({ t: "here", kit: id })
    const mine = () =>
      this.of("people").some((f) => JSON.stringify(f.set).includes(id))
    await until(mine, "settled", 15_000)
  }

  protected override receive(data: string | ArrayBuffer) {
    if (typeof data !== "string") {
      const message = readDoc(new Uint8Array(data))
      if (message) this.binary.push(message)
      return
    }
    this.received += data.length
    if (data.startsWith(MARK) && !this.reads) this.marks.push(data)
    else super.receive(data)
  }
}

/** Messages that the API already has of a conversation. */
export const saved = (count: number, chars = 2): LogEntry[] =>
  Array.from({ length: count }, (_, i) => {
    const parts = text(`${i} `.padEnd(chars, "x"))
    const message = JSON.stringify({ id: `m${i}`, parts, status: "done" })
    return {
      ...{ seq: i + 1, kind: "message", actor: "user:eva", by: null },
      ...{ at: Date.now(), binds: null },
      data: toBase64(new TextEncoder().encode(message)),
    }
  })

/** Serves the request for a block in place of the API, when the test wants another answer. */
export function onLoad(
  api: FakeApi,
  reply: (block: string, real: Response) => Response | Promise<Response>,
) {
  const real = api.handle.bind(api)
  api.handle = async (request) => {
    const answer = await real(request)
    const { pathname, searchParams } = new URL(request.url)
    if (!pathname.endsWith("/state")) return answer
    return reply(searchParams.get("block") ?? "", answer)
  }
}

/** Everything this room asked the API for from now on. */
export function calls(api: FakeApi, name: string): string[] {
  const real = api.handle.bind(api)
  const seen: string[] = []
  api.handle = async (request) => {
    const sent =
      decodeURIComponent(request.url) + (await request.clone().text())
    if (sent.includes(name)) seen.push(new URL(request.url).pathname)
    return real(request)
  }
  return seen
}
