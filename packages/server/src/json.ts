import { isObject } from "@netunolabs/relay-contract"

/** The object in this text, or null. */
export function objectOf(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text)
    return isObject(v) ? v : null
  } catch {
    return null
  }
}

/** The JSON object of a request, or null if there is none, or if it is larger than `max` bytes. */
export async function readObject(
  request: Request,
  max: number,
): Promise<Record<string, unknown> | null> {
  const text = new TextDecoder()
  let [said, size] = ["", 0]
  for await (const part of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.byteLength
    if (size > max) return null
    said += text.decode(part, { stream: true })
  }
  return objectOf(said + text.decode())
}
