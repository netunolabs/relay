/** Who keeps the room: nobody, a Durable Object next to it, or your app's API. */
export const MODES = ["none", "embedded", "api"] as const

export type Mode = (typeof MODES)[number]

export const isMode = (v: unknown): v is Mode => MODES.some((m) => m === v)
