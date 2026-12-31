import { isRoom } from "@netunolabs/relay-contract"
import type { RelayConfig } from "../../config.ts"
import type { CallsAsk, RowsAsk, Source } from "../protocol.ts"
import { USUAL_ROWS } from "../protocol.ts"
import { badRequest } from "../refused.ts"
import type { Cloudflare } from "./cloudflare.ts"
import { Objects } from "./objects.ts"
import * as sql from "./queries.ts"
import {
  callOf,
  type End,
  EV_OF,
  metricRows,
  numbered,
  roomRows,
  timeBefore,
} from "./rows.ts"

const DAY = 1_440
const MAX_ROWS = 1_000

const checked = (room: string | undefined): { room?: string } => {
  if (room === undefined) return {}
  if (isRoom(room)) return { room }
  throw badRequest(`"${room}" is not a room name`)
}

/** What a query needs to bring this page. */
export const pageOf = ({ room, before, max = USUAL_ROWS }: RowsAsk) => ({
  minutes: DAY,
  max: Math.min(max, MAX_ROWS),
  ...(before === undefined ? {} : { below: timeBefore(before) }),
  ...checked(room),
})

function endOf({ upstream, callbackUrl, agentUrl }: RelayConfig): End {
  const isApi = upstream === "api"
  const to = isApi ? callbackUrl : agentUrl
  return { leg: isApi ? "api" : "agent", to: to ? new URL(to) : null }
}

/** What comes from the metrics: the rooms, the calls and the sums. */
export function measuredBy(
  cloudflare: Cloudflare,
  dataset: string,
  config: RelayConfig,
  say: (line: string) => void,
) {
  const objects = new Objects(cloudflare, config.name)
  const end = endOf(config)
  let isTold = false
  // The token may read the metrics and not the list of objects: the rest goes on without it.
  const stored = async () => {
    try {
      return [await objects.row()]
    } catch (e) {
      if (!isTold)
        say(`without the count of the objects: ${(e as Error).message}`)
      isTold = true
      return []
    }
  }
  return {
    async rooms() {
      const query = sql.rooms(dataset, DAY, MAX_ROWS + 1)
      const rows = await cloudflare.metrics(query)
      return {
        rooms: roomRows(rows.slice(0, MAX_ROWS)),
        hasMore: rows.length > MAX_ROWS,
      }
    },
    async calls({ route, ...ask }: CallsAsk) {
      const evs = Object.entries(EV_OF).flatMap(([name, ev]) => {
        // Embedded keeps the rooms inside the relay, and only the agent is a call.
        const isMade = end.leg === "api" || name === "turn"
        return isMade && (!route || route === name) ? [ev] : []
      })
      if (!evs.length) return { rows: [], hasMore: false }
      const page = pageOf(ask)
      const read = async (max: number) => {
        const query = sql.measured(dataset, evs, { ...page, max })
        return (await cloudflare.metrics(query)).map((row) => callOf(row, end))
      }
      return numbered(read, { before: ask.before, max: page.max })
    },
    async metrics() {
      const [rows, more] = await Promise.all([
        cloudflare.metrics(sql.metrics(dataset, DAY)),
        stored(),
      ])
      return { metrics: [...metricRows(rows), ...more] }
    },
  } satisfies Partial<Source>
}
