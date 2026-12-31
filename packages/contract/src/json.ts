/** How many characters this takes in JSON. Infinity for what does not become JSON. */
export function jsonChars(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? Infinity
  } catch {
    return Infinity
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
