import type { ApiRoute } from "../inspect/protocol.ts"
import type { Breakage, CallRoute, Outbound } from "../local/outbound.ts"

interface Rule {
  route: ApiRoute
  breakage: Breakage
  /** How many calls will still break. `Infinity` when there is no limit. */
  left: number
  over: () => void
}

/** What to break in the room's calls, by route. */
export class Breakages {
  private readonly rules = new Set<Rule>()

  constructor(outbound: Outbound) {
    outbound.breaks = (route) => this.breakageOf(route)
  }

  /** Breaks a route `times` times, or until someone turns it off. Returns how to turn it off. */
  add(
    route: ApiRoute,
    breakage: Breakage,
    times: number | undefined,
    over: () => void,
  ): () => void {
    const rule = { route, breakage, left: times ?? Infinity, over }
    this.rules.add(rule)
    return () => void this.rules.delete(rule)
  }

  /** A named route wins over `*`, and the newest rule wins over the oldest. */
  private breakageOf(route: CallRoute): Breakage | null {
    const all = [...this.rules]
    const rule =
      all.findLast((one) => one.route === route) ??
      all.findLast((one) => one.route === "*")
    if (!rule) return null
    if (--rule.left < 1) rule.over()
    return rule.breakage
  }
}
