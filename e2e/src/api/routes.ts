import type { IncomingMessage } from "node:http"

export type Route = "ticket" | "sync" | "snapshot" | "state" | "turn"

/** Where the SDK handler is mounted: the relay gets this whole path. */
export const HANDLER = "/internal/relay"

const ROUTES = new Map<string, Route>([
  ["POST /ticket", "ticket"],
  [`POST ${HANDLER}/sync`, "sync"],
  [`POST ${HANDLER}/snapshot`, "snapshot"],
  [`POST ${HANDLER}/turn`, "turn"],
])
const STATE = new RegExp(`^GET ${HANDLER}/rooms/[^/]+/state$`)

/** The routes of the contract: a scenario can break them, and they are measured. */
export function routeOf({ method, url = "" }: IncomingMessage): Route | null {
  const at = `${method} ${url.split("?", 1)[0]}`
  return STATE.test(at) ? "state" : (ROUTES.get(at) ?? null)
}
