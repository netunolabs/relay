import type { OutgoingHttpHeaders } from "node:http"
import { isRoom } from "@netunolabs/relay-contract"
import type {
  Breakage,
  CallWatcher,
  Outbound,
  Outgoing,
} from "../local/outbound.ts"
import {
  type CallDetail,
  type CallRow,
  type CallsAsk,
  MAX_CALLS,
  type Rows,
} from "./protocol.ts"
import { bodyOf, Kept, Tape } from "./tape.ts"

const MAX_BYTES = 32_000_000

interface Taken {
  n: number
  row: CallRow
  sent: Kept
  received: Kept
  /** The answer came compressed, and is not text. */
  isPacked: boolean
  /** On the clock of `performance`: the other one can go back midway. */
  began: number
}

const IN_PATH = /\/rooms\/([^/?]+)\//
// Only before the first list: a field of the doc can also be called `room`.
const IN_BODY = /^\{[^{}[\]]*?"room":"([^"\\]+)"/

function roomIn(text: string, shape: RegExp): string | null {
  try {
    const room = decodeURIComponent(shape.exec(text)?.[1] ?? "")
    return isRoom(room) ? room : null
  } catch {
    return null
  }
}

const isPacked = ({ "content-encoding": how }: OutgoingHttpHeaders): boolean =>
  how !== undefined && how !== "identity"

function provokedIn(breakage: Breakage | null): string | null {
  if (!breakage) return null
  if (breakage.how === "status") return `answered ${breakage.status}`
  if (breakage.how === "slow") return `waited ${breakage.ms} ms before going`
  return "arrived, and the answer was lost"
}

/** Each call that the Worker made, with both bodies. */
export class Calls {
  private readonly tape = new Tape<Taken>(
    ...([MAX_CALLS, MAX_BYTES] as const),
    ({ sent, received }) => [sent, received],
  )
  /** The numbers of the ones that changed since someone last asked. */
  private readonly fresh = new Set<number>()
  private readonly undo: () => void

  constructor(outbound: Outbound) {
    this.undo = outbound.opened((call) => this.follow(call))
  }

  close() {
    this.undo()
  }

  rows(ask: CallsAsk): Rows<CallRow> {
    const { room, route } = ask
    const { rows, hasMore } = this.tape.rows(
      ask,
      ({ row }) =>
        (room === undefined || row.room === room) &&
        (route === undefined || row.route === route),
    )
    return { rows: rows.map(({ row }) => ({ ...row })), hasMore }
  }

  find(n: number): CallDetail | null {
    const taken = this.tape.find(n)
    if (!taken) return null
    const { row, sent, received } = taken
    return {
      ...{ ...row, sent: bodyOf(sent) },
      received: bodyOf(received, taken.isPacked),
    }
  }

  /** The ones that started or changed since the last time this was asked. */
  changed(): CallRow[] {
    const all = [...this.fresh].sort((a, b) => a - b)
    this.fresh.clear()
    return all.flatMap((n) => {
      const taken = this.tape.find(n)
      return taken ? [{ ...taken.row }] : []
    })
  }

  private touch(n: number) {
    this.fresh.add(n)
    const [oldest] = this.fresh
    // With no screen open, nobody asks.
    if (this.fresh.size > MAX_CALLS && oldest !== undefined)
      this.fresh.delete(oldest)
  }

  private follow(call: Outgoing): CallWatcher {
    const { leg, route, method, address, breakage } = call
    // Only the room's diagnosis asks this, and this same screen is what asks for it.
    if (leg === "cloudflare") return {}
    const taken = this.tape.add((n) => ({
      ...{ n, sent: new Kept(), received: new Kept() },
      ...{ began: performance.now(), isPacked: false },
      row: {
        ...{ n, at: Date.now(), leg, route: route ?? "", method, address },
        ...{ room: roomIn(address, IN_PATH), status: null, failure: null },
        ...{ ms: null, totalMs: null, sentBytes: 0, receivedBytes: 0 },
        provoked: provokedIn(breakage),
      },
    }))
    const { row, sent, received, began } = taken
    const spent = () => Math.round((performance.now() - began) * 10) / 10
    const grow = (body: Kept, bytes: Buffer) => {
      const before = this.tape.weightOf(taken)
      body.add(bytes)
      this.tape.weigh(taken, before)
    }
    this.touch(taken.n)
    return {
      sent: (bytes) => {
        grow(sent, bytes)
        row.sentBytes = sent.bytes
        row.room ??= roomIn(sent.data.toString("utf8", 0, 1_000), IN_BODY)
      },
      answered: (status, headers) => {
        taken.isPacked = isPacked(headers)
        row.status = status
        row.ms = spent()
        this.touch(taken.n)
      },
      received: (bytes) => {
        grow(received, bytes)
        row.receivedBytes = received.bytes
      },
      ended: (failure) => {
        row.failure = failure
        row.totalMs = spent()
        this.touch(taken.n)
      },
    }
  }
}
