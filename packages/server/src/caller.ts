import { signedHeaders } from "@netunolabs/relay-contract/calls"
import { isRefusal, RelayError, type RelayErrorCode } from "./error.ts"
import { objectOf } from "./json.ts"

// To load a block, the room waits up to 15 s for the app's API: the deadline here is longer.
export const DEADLINE_MS = 20_000
const RETRY_MS = [250, 1_000, 3_000]

/** Ends early if `signal` does. */
export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    const end = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", end)
      done()
    }
    const timer = setTimeout(end, ms)
    signal?.addEventListener("abort", end)
    if (signal?.aborted) end()
  })

/** What passes on its own: the network, a deploy, a room that crashed midway. */
export const isPassing = (e: unknown): e is RelayError =>
  e instanceof RelayError &&
  (e.status === 0 || e.status >= 500) &&
  // Only someone changing the relay config fixes it: waiting would only delay the error.
  e.code !== "misconfigured"

function codeOf(status: number, said: unknown): RelayErrorCode {
  if (isRefusal(said)) return said
  // The error page of a proxy, or the wrong URL.
  return status >= 500 ? "unavailable" : "unreachable"
}

function write(payload: object): string {
  try {
    return JSON.stringify(payload)
  } catch (cause) {
    const what = "what goes to the relay must be something JSON can write"
    throw new RelayError("bad_request", what, { cause })
  }
}

/** Signs the calls to the relay, and makes them. */
export class Caller {
  private readonly origin: string
  private readonly secret: string

  constructor(origin: string, secret: string) {
    this.origin = origin
    this.secret = secret
  }

  /** With `again`, repeats what passes on its own. All within a single deadline. */
  async call<T>(path: string, payload: object, again: boolean): Promise<T> {
    const end = Date.now() + DEADLINE_MS
    for (let tries = 0; ; tries++) {
      try {
        return await this.once<T>(path, payload, end - Date.now())
      } catch (e) {
        const pause = RETRY_MS[tries]
        if (!again || !isPassing(e) || pause === undefined) throw e
        if (Date.now() + pause >= end) throw e
        await sleep(pause)
      }
    }
  }

  /** `cut` ends it before `ms`. */
  async once<T>(
    path: string,
    payload: object,
    ms: number,
    cut?: AbortSignal,
  ): Promise<T> {
    const deadline = AbortSignal.timeout(Math.max(1, ms))
    const signal = cut ? AbortSignal.any([cut, deadline]) : deadline
    const { status, text } = await this.post(path, write(payload), signal)
    const answer = objectOf(text)
    if (status === 200 && answer) return answer as T
    const { code: said, failed, name } = answer ?? {}
    const code = codeOf(status, said)
    // On a `misconfigured`, the variable that the relay lacks.
    const what = typeof name === "string" ? `${code}: ${name}` : code
    throw new RelayError(code, `${path}: ${what} (${status})`, {
      status,
      ...(Array.isArray(failed) ? { failed } : {}),
    })
  }

  private async post(path: string, body: string, signal: AbortSignal) {
    const url = `${this.origin}/internal/${path}`
    const method = "POST"
    const headers = await signedHeaders(this.secret, method, url, body)
    // A redirect would take the body and the signature to another URL.
    const redirect = "manual"
    try {
      const res = await fetch(url, { method, headers, body, redirect, signal })
      return { status: res.status, text: await res.text() }
    } catch (cause) {
      const code = signal.aborted ? "timeout" : "unreachable"
      throw new RelayError(code, `${path}: ${code}`, { cause })
    }
  }
}
