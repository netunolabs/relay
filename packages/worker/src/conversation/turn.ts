import {
  cleanText,
  type Line,
  type MessageStatus,
  type Part,
  turnLineOf,
} from "@netunolabs/relay-contract"
import { LineTooLong, linesOf, piecesOf } from "./lines.ts"

const RETRY_MS = [1_000, 3_000]
// It fits in the 60 s of silence, counted from the drop: the room is the one that gives up, and the
// screen knows why.
export const RESUME_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 20_000]
// An API that accepts the request and hangs must not use up the other tries.
const MUTE_MS = 10_000
const STEADY_MS = 30_000
const MAX_REASON = 64
const MAX_REFUSAL_CHARS = 10_000

/** How an answer ended. */
export interface End {
  status: MessageStatus
  reason?: string
  stoppedBy?: string
}

export const interrupted = (reason: string): End => ({
  status: "interrupted",
  reason,
})
const failed = (reason: string): End => ({ status: "failed", reason })

export interface Exchange {
  /** Cancels the request. The reason is the `End` the answer gets. */
  cut: AbortController
  quietMs: number
  maxMs: number
  /** With a mark, the API continues from there the answer it already started. */
  request(signal: AbortSignal, after: string | null): Promise<Response>
  /** The agent said this too. Returns whether it fit. */
  say(line: Line): boolean
  /** This takes the place of what it said. Returns whether it fit. */
  replace(parts: Part[]): boolean
  /** The API can continue from here. */
  reach(cursor: string): void
  /**
   * The last mark. If there is one at the start, the room restarted in the middle of the
   * answer.
   */
  marked(): string | null
  /** The API spoke again. What came after the last mark will come again. */
  resumed(): void
  resumeMs?: readonly number[]
  muteMs?: number
  steadyMs?: number
}

/** Makes the request, listens to the answer and returns how it ended. */
export async function converse(exchange: Exchange): Promise<End> {
  const { cut, quietMs, maxMs } = exchange
  const late = (reason: string) => cut.abort(interrupted(reason))
  const total = setTimeout(late, maxMs, "too_long")
  let quiet = setTimeout(late, quietMs, "quiet")
  const heard = () => {
    clearTimeout(quiet)
    quiet = setTimeout(late, quietMs, "quiet")
  }
  const aborted = new Promise<End>((resolve) => {
    const { signal } = cut
    signal.addEventListener("abort", () => resolve(signal.reason as End))
  })
  try {
    // A cancelled request may never answer: the answer ends without waiting for it.
    return await Promise.race([aborted, listen(exchange, heard)])
  } finally {
    clearTimeout(total)
    clearTimeout(quiet)
  }
}

const discard = (res: Response | null) =>
  void res?.body?.cancel().catch(() => {})

async function listen(exchange: Exchange, heard: () => void): Promise<End> {
  const { signal } = exchange.cut
  if (exchange.marked() !== null) return resume(exchange, heard, "restart")
  for (let tries = 0; ; tries++) {
    heard()
    const res = await ask(exchange, null, signal)
    if (res?.status === 200)
      return (
        (await read(exchange, res, heard)) ?? resume(exchange, heard, "cut")
      )
    if (res && res.status < 500)
      return failed(await refusalOf(res, signal, heard))
    discard(res)
    const pause = RETRY_MS[tries]
    if (pause === undefined)
      return failed(res ? `http_${res.status}` : "unreachable")
    await scheduler.wait(pause, { signal })
  }
}

// After a 200, a request from the start would be charged again: only a mark can be resumed. A new
// mark, or a connection that lasted, renews the tries.
async function resume(
  exchange: Exchange,
  heard: () => void,
  why: "cut" | "restart",
): Promise<End> {
  const { cut, resumeMs = RESUME_MS, steadyMs = STEADY_MS } = exchange
  const { signal } = cut
  let lost = interrupted(why)
  heard()
  for (let tries = 0; ; ) {
    const after = exchange.marked()
    const pause = resumeMs[tries++]
    if (after === null || pause === undefined) return lost
    await scheduler.wait(pause, { signal })
    const res = await askBack(exchange, after)
    if (res?.status !== 200) {
      discard(res)
      if (res && res.status < 500) return lost
      continue
    }
    const since = Date.now()
    const end = await read(exchange, res, heard, after)
    if (end) return end
    heard()
    lost = interrupted("cut")
    const isSteady = Date.now() - since >= steadyMs
    if (isSteady || exchange.marked() !== after) tries = 0
  }
}

async function ask(
  exchange: Exchange,
  after: string | null,
  signal: AbortSignal,
): Promise<Response | null> {
  const res = await exchange.request(signal, after).catch(() => null)
  if (signal.aborted) discard(res)
  signal.throwIfAborted()
  return res
}

/** Asks to continue. If it stays silent for too long, the API counts as down. */
async function askBack(
  exchange: Exchange,
  after: string,
): Promise<Response | null> {
  const { cut, muteMs = MUTE_MS } = exchange
  const mute = new AbortController()
  const late = Promise.withResolvers<null>()
  const timer = setTimeout(() => {
    late.resolve(null)
    mute.abort()
  }, muteMs)
  const signal = AbortSignal.any([cut.signal, mute.signal])
  try {
    return await Promise.race([ask(exchange, after, signal), late.promise])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Reads to the end of the answer. `null` means the connection dropped first. After a mark, what
 * the screen already has only goes when something replaces it.
 */
async function read(
  { cut, say, replace, reach, resumed }: Exchange,
  { body }: Response,
  heard: () => void,
  after: string | null = null,
): Promise<End | null> {
  if (!body) return null
  let isBack = after === null
  try {
    for await (const text of linesOf(body, cut.signal, heard)) {
      const line = turnLineOf(text)
      if (!line) break
      if (line.type === "ping") continue
      if (line.type === "error") return failed(line.code)
      // The API may repeat the mark it continues from: that is not news yet.
      if (!isBack && line.type === "mark" && line.cursor === after) continue
      if (!isBack) resumed()
      isBack = true
      if (line.type === "mark") {
        reach(line.cursor)
        continue
      }
      if (line.type === "finish") {
        const fits = !line.parts || replace(line.parts)
        return fits ? { status: "done" } : interrupted("too_big")
      }
      if (!say(line)) return interrupted("too_big")
    }
  } catch (e) {
    if (e instanceof LineTooLong) return interrupted("too_big")
  }
  return null
}

async function refusalOf(
  { status, body }: Response,
  signal: AbortSignal,
  heard: () => void,
): Promise<string> {
  const unnamed = `http_${status}`
  if (!body) return unnamed
  let said = ""
  try {
    for await (const piece of piecesOf(body, signal, heard)) {
      said += piece
      if (said.length > MAX_REFUSAL_CHARS) return unnamed
    }
    const { code } = JSON.parse(said) as { code?: unknown }
    if (typeof code !== "string") return unnamed
    return cleanText(code.slice(0, MAX_REASON)) || unnamed
  } catch {}
  return unnamed
}
