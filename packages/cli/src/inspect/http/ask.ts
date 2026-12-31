import type { IncomingMessage } from "node:http"
import { isName, isObject, isRoom } from "@netunolabs/relay-contract"
import {
  MAX_FRAMES,
  type RowsAsk,
  type Shelf,
  type SqlAsk,
} from "../protocol.ts"
import { badRequest, Refused } from "../refused.ts"

const MAX_BODY = 100_000

type Fields = Record<string, unknown>

export function roomOf(room: unknown): string {
  if (isRoom(room)) return room
  throw badRequest(`"${room}" is not a room name`)
}

export function conversationOf(conversation: unknown): string {
  if (isName(conversation)) return conversation
  throw badRequest(`"${conversation}" is not a conversation name`)
}

export function shelfOf(of: unknown): Shelf {
  if (of === "room" || of === "archive") return of
  throw badRequest('the disk is "room" or "archive"')
}

export function numberOf(text: string | undefined): number {
  const n = /^\d{1,15}$/.test(text ?? "") ? Number(text) : 0
  if (n > 0) return n
  throw badRequest(`"${text}" is not a number`)
}

/** The filters that are text and came in the URL. */
export const wordsIn = <K extends string>(
  query: URLSearchParams,
  names: readonly K[],
): Partial<Record<K, string>> =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = query.get(name)
      return value ? [[name, value]] : []
    }),
  ) as Partial<Record<K, string>>

export function pageIn(query: URLSearchParams): Omit<RowsAsk, "room"> {
  const { before, max } = wordsIn(query, ["before", "max"])
  return {
    ...(before ? { before: numberOf(before) } : {}),
    ...(max ? { max: Math.min(numberOf(max), MAX_FRAMES) } : {}),
  }
}

export function sqlOf({ room, of, query }: Fields): SqlAsk {
  if (typeof query !== "string") throw badRequest("missing query")
  return { room: roomOf(room), of: shelfOf(of), query }
}

/** The body of a `POST`, which is always an object. */
export async function bodyOf(req: IncomingMessage): Promise<Fields> {
  const parts: Buffer[] = []
  let size = 0
  // Closed midway, the request would take the answer with it.
  const pieces = req.iterator({ destroyOnReturn: false })
  for await (const part of pieces as AsyncIterable<Buffer>) {
    size += part.byteLength
    if (size > MAX_BODY)
      throw new Refused(413, "too_big", "the request is too big")
    parts.push(part)
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(parts).toString())
    if (isObject(body)) return body
  } catch {}
  throw badRequest("the request is not a JSON object")
}
