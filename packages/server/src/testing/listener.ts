import {
  type TurnLine,
  type TurnRequest,
  turnLineOf,
} from "@netunolabs/relay-contract"
import {
  type Api,
  described,
  must,
  Refused,
  reasonOf,
  routes,
  Violation,
} from "./api.ts"
import { questionOf } from "./fixtures.ts"
import type { TurnCheck } from "./rule.ts"

/** A new request to this agent, as the room sends it. */
export function askOf(
  { agent, by, text = "hi" }: Pick<TurnCheck, "agent" | "by" | "text">,
  { room, conversation }: Pick<TurnRequest, "room" | "conversation">,
  at: number,
): TurnRequest {
  const question = { ...questionOf(1, by, at, text), to: [agent] }
  const turn = crypto.randomUUID()
  const asked = { replyTo: question.id, messages: [question] }
  return { room, conversation, turn, agent, by, ...asked }
}

async function* rowsOf(body: ReadableStream<Uint8Array>) {
  const text = new TextDecoder()
  let rest = ""
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    const rows = (rest + text.decode(part, { stream: true })).split("\n")
    rest = rows.pop() ?? ""
    yield* rows
  }
  yield rest
}

const BEAT_MS = 100

async function within<T>(ms: number, work: Promise<T>, why: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, fail) => {
    // In short beats: when a busy machine stops this process, the API does not pay for that time.
    const wait = (left: number) => {
      timer = setTimeout(
        () => {
          if (left > BEAT_MS) wait(left - BEAT_MS)
          else fail(new Violation(why))
        },
        Math.min(left, BEAT_MS),
      )
    }
    wait(ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/** An agent's answer, heard as the room hears it. */
export class Listener {
  private readonly cut = new AbortController()
  private rows: AsyncIterator<string> | undefined

  /** Asks for the answer and waits for the first line, together: a proxy can hold the header until then. */
  async open(api: Api, request: TurnRequest, ms: number, why: string) {
    const first = async () => {
      const { signal } = this.cut
      const response = await api.open(routes.turn(request), { signal })
      const { status, body } = response
      if (status !== 200 || !body) {
        const said = { status, body: await response.text() }
        throw new Refused(`\`turn\` answered ${described(said)}`)
      }
      this.rows = rowsOf(body)
      return this.read()
    }
    return within(ms, first(), why).catch((e) => {
      this.hangUp()
      throw e
    })
  }

  /** The next line, or null if the answer ended. */
  next(ms: number, why: string): Promise<TurnLine | null> {
    return within(ms, this.read(), why)
  }

  private async read(): Promise<TurnLine | null> {
    try {
      for (;;) {
        const { done, value } = (await this.rows?.next()) ?? { done: true }
        if (done) return null
        if (!value.trim()) continue
        const line = turnLineOf(value)
        must(!!line, `a line is not in the contract: ${value.slice(0, 200)}`)
        return line
      }
    } catch (e) {
      if (e instanceof Violation) throw e
      throw new Violation(`the answer dropped midway: ${reasonOf(e)}`)
    }
  }

  /** Hangs up, as the room does when someone says to stop. */
  hangUp() {
    this.cut.abort()
  }
}
