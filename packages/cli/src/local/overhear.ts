import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http"
import { CUT } from "./forward.ts"
import type { CallWatcher } from "./outbound.ts"

const bytesOf = (chunk: unknown, encoding: unknown): Buffer | null => {
  if (typeof chunk === "string")
    return Buffer.from(
      chunk,
      typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8",
    )
  return chunk instanceof Uint8Array ? Buffer.from(chunk) : null
}

/**
 * Tells the watchers what goes through in a request and in its answer, without changing it.
 * Returns how to say that the answer failed.
 */
export function overhear(
  req: IncomingMessage,
  res: ServerResponse,
  watchers: CallWatcher[],
): (failure: string | undefined) => void {
  let failure: string | null = null
  req.on("data", (bytes: Buffer) => {
    for (const one of watchers) one.sent?.(bytes)
  })
  // Listening alone would start the body, and whoever forwards it may still be waiting.
  req.pause()

  const received = (chunk: unknown, encoding: unknown) => {
    const bytes = failure === null ? bytesOf(chunk, encoding) : null
    if (bytes?.length) for (const one of watchers) one.received?.(bytes)
  }
  const { writeHead, write, end } = res
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    const given = rest.at(-1)
    const headers: OutgoingHttpHeaders = {
      ...res.getHeaders(),
      ...(typeof given === "object" && !Array.isArray(given) ? given : {}),
    }
    if (failure === null)
      for (const one of watchers) one.answered?.(status, headers)
    return Reflect.apply(writeHead, res, [status, ...rest])
  }) as typeof writeHead
  res.write = ((...args: unknown[]) => {
    received(args[0], args[1])
    return Reflect.apply(write, res, args)
  }) as typeof write
  res.end = ((...args: unknown[]) => {
    received(args[0], args[1])
    return Reflect.apply(end, res, args)
  }) as typeof end
  res.once("close", () => {
    const why = failure ?? (res.writableFinished ? null : CUT)
    for (const one of watchers) one.ended?.(why)
  })
  return (why) => {
    failure ??= why ?? null
  }
}
