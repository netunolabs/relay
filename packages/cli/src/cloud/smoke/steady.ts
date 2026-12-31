import { get as getPlain } from "node:http"
import { get as getSecure } from "node:https"
import { text } from "node:stream/consumers"

export const CALM_MS = 30_000
const LIMIT_MS = 120_000
const EVERY_MS = 1_000
const ANSWER_MS = 10_000
const AT_ONCE = 3

interface Clock {
  now(): number
  sleep(ms: number): Promise<unknown>
}

const clock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
}

export interface Patience {
  /** How long there must be only right answers. Zero: the first batch is enough. */
  calm?: number
  /** Until when the calm can start. After that, it still runs in full. */
  limit?: number
  time?: Clock
}

// Each edge server changes at its own time: one right answer does not speak for the others.
/** Waits for something to be true everywhere. `read` returns `null`, or what came instead. */
export async function steady(
  what: string,
  read: () => Promise<string | null>,
  { calm = CALM_MS, limit = LIMIT_MS, time = clock }: Patience = {},
) {
  const end = time.now() + limit
  let since: number | null = null
  let last = "nothing"
  for (;;) {
    const asked = time.now()
    const answers = await Promise.all(
      Array.from({ length: AT_ONCE }, () =>
        read().catch((e: Error) => String(e.cause ?? e)),
      ),
    )
    const wrong = answers.find((answer) => answer !== null)
    if (wrong === undefined) {
      since ??= asked
      if (asked - since >= calm) return
    } else {
      since = null
      last = wrong
    }
    if (since === null && time.now() >= end)
      throw new Error(
        `did not arrive in time: ${what} (the last error: ${last})`,
      )
    await time.sleep(Math.max(0, asked + EVERY_MS - time.now()))
  }
}

export interface Answer {
  status: number
  location: string
  body: string
}

/**
 * Asks on a new connection. The `fetch` of Node speaks HTTP/2, which ignores `connection: close`:
 * every question would go to the same edge server.
 */
export const askFresh = (url: string) =>
  new Promise<Answer>((done, fail) => {
    const get = url.startsWith("https:") ? getSecure : getPlain
    const signal = AbortSignal.timeout(ANSWER_MS)
    // `workers.dev` refuses a caller that does not say what it is, before the Worker runs.
    const headers = { "user-agent": "realtime-smoke" }
    get(url, { agent: false, headers, signal }, (res) => {
      const { statusCode: status = 0, headers } = res
      const { location = "" } = headers
      text(res).then((body) => done({ status, location, body }), fail)
    }).on("error", fail)
  })
