import type { RoomStatus } from "@netunolabs/relay-client"

export async function until<T>(
  read: () => T | Promise<T>,
  what: string,
  { ms = 10_000, every = 10 } = {},
): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error(`did not arrive in time: ${what}`)
    await new Promise((r) => setTimeout(r, every))
  }
}

/** Everything that someone saw of a connection, in order. */
export function phasesOf(view: {
  get(): { status: RoomStatus }
  subscribe(listener: () => void): unknown
}): string[] {
  const phases: string[] = []
  view.subscribe(() => {
    const { status } = view.get()
    const why =
      "reason" in status
        ? status.reason
        : "code" in status && (status.code ?? "network")
    const phase = why ? `${status.phase} ${why}` : status.phase
    if (phases.at(-1) !== phase) phases.push(phase)
  })
  return phases
}
