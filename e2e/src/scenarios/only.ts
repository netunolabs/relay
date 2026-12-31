import type { Backstage } from "../backstage.ts"
import { Skipped } from "../steps.ts"

type Work = () => Promise<unknown>
type Where = Pick<Backstage, "mode">

export const NO_BLOCKS = "`none` has no docs and no conversations"

export const NO_ROUTE = {
  none: "the room keeps nothing, and asks the API for nothing",
  embedded: "the relay keeps the room, not the HTTP route to the API",
}

const unless = (why: string | null, work: Work): Work =>
  why === null ? work : async () => new Skipped(why)

/** For what checks, or breaks, the route the room uses to deliver and ask what the API keeps. */
export const overRoute = ({ mode }: Where, work: Work) =>
  unless(mode === "api" ? null : NO_ROUTE[mode], work)

/** For what needs a doc or a conversation. */
export const onBlocks = ({ mode }: Where, work: Work) =>
  unless(mode === "none" ? NO_BLOCKS : null, work)
