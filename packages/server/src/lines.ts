import { isObject, type TurnLine } from "@netunolabs/relay-contract"

/** How much silence from an agent the room hears before a `ping` in its place. */
export const PING_MS = 15_000
const PING: TurnLine = { type: "ping" }

const encoder = new TextEncoder()
const encoded = (line: TurnLine) => encoder.encode(`${JSON.stringify(line)}\n`)

const isLast = ({ type }: TurnLine) => type === "finish" || type === "error"

/** The last line of a generator that ends with `return { code }`: it is late for a status. */
function refusalIn(returned: unknown): TurnLine | null {
  const code = isObject(returned) ? returned.code : null
  return typeof code === "string" ? { type: "error", code } : null
}

/** Whatever comes first: the line, the silence or the cut. No timer or listener is left after it. */
async function heardFrom<T>(
  next: Promise<T>,
  signal: AbortSignal,
): Promise<T | "quiet" | "cut"> {
  let letGo = () => {}
  const other = new Promise<"quiet" | "cut">((done) => {
    if (signal.aborted) return done("cut")
    const timer = setTimeout(done, PING_MS, "quiet")
    const onCut = () => done("cut")
    signal.addEventListener("abort", onCut)
    letGo = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", onCut)
    }
  })
  try {
    return await Promise.race([next, other])
  } finally {
    letGo()
  }
}

/** Lets the agent go. It waits only for one that finished: one that was cut may not look at the signal. */
async function dismiss(agent: AsyncIterator<TurnLine>, signal: AbortSignal) {
  const leave = async () => void (await agent.return?.())
  const left = leave().catch((e) => {
    if (!signal.aborted) console.error(e)
  })
  if (!signal.aborted) await left
}

async function* bytesOf(
  lines: AsyncIterable<TurnLine>,
  { signal }: AbortController,
  ended: () => void,
): AsyncGenerator<Uint8Array> {
  // A proxy can hold the header until the first byte, and the room must know at once that it
  // was heard: the agent can take long to say its first word.
  yield encoded(PING)
  const agent = lines[Symbol.asyncIterator]()
  try {
    let next = agent.next()
    for (;;) {
      const heard = await heardFrom(next, signal)
      if (heard === "cut") return
      if (heard === "quiet") {
        yield encoded(PING)
        continue
      }
      const line: TurnLine | null = heard.done
        ? refusalIn(heard.value)
        : heard.value
      if (!line) return
      const last = isLast(line)
      if (last) ended()
      yield encoded(line)
      if (last) return
      next = agent.next()
    }
  } catch (e) {
    if (signal.aborted) return
    // The 200 is already out: this error cannot reach whoever mounted the handler any more.
    console.error(e)
    ended()
    yield encoded({ type: "error", code: "agent_failed" })
  } finally {
    await dismiss(agent, signal)
  }
}

/** An agent's answer, one line at a time, as the room reads it. */
export function linesOf(
  lines: AsyncIterable<TurnLine>,
  cut: AbortController,
  letGo: () => void,
): ReadableStream<Uint8Array> {
  // An agent that finished was not cut: the room hangs up right after the last line.
  let isOver = false
  const ended = () => {
    isOver = true
    letGo()
  }
  const bytes = bytesOf(lines, cut, ended)
  let isOpen = true
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await bytes.next()
      if (!isOpen) return
      if (!done) return controller.enqueue(value)
      controller.close()
      letGo()
    },
    cancel() {
      isOpen = false
      if (!isOver) cut.abort()
      letGo()
      // Without waiting: an agent that already said its last line may still be saving.
      void bytes.return(undefined)
    },
  })
}
