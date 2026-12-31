import { type Block, DOC } from "@netunolabs/relay-contract"
import type { Eventually } from "../handler.ts"
import { type Api, Skip } from "./api.ts"
import type { Cast } from "./fixtures.ts"

/** The agent that the check calls. */
export interface TurnCheck {
  /** `agent:<id>` of an agent that takes a few seconds to answer. */
  agent: string
  /** `user:<id>` of someone who can call it in the rooms of `room`. */
  by: string
  /** What to ask it. */
  text?: string
  /**
   * Whether the agent of this turn is still working. Without it, the check cannot tell that a cut stops
   * the agent.
   */
  isWorking?(turn: string): Eventually<boolean>
  /**
   * How many times the agent has started, in this turn or in all of them. Without it, the check cannot
   * tell that a repeated request does not charge twice.
   */
  starts?(turn: string): Eventually<number>
}

export interface CheckOptions {
  /** Where the handler is mounted: the same as the `CALLBACK_URL` of the relay. */
  url: string
  callbackSecret: string
  /** The mode of the relay. In `embedded`, it asks only for the turn. Default: `api`. */
  mode?: "api" | "embedded"
  /**
   * The name of a new room that the app accepts. Default: `check:<uuid>`. What each rule saves stays
   * there: use a test database.
   */
  room?(): Eventually<string>
  /** The conversation that the rules write in, if the app does not accept any name. Default: `check`. */
  conversation?: string
  /**
   * Who writes in the rooms, if the app only accepts who it knows: two `user:<id>` and an `agent:<id>`.
   * Default: `user:check-0`, `user:check-1` and `agent:check`.
   */
  people?: string[]
  /** `false` if the app keeps only conversations: the rules of the doc are skipped. Default: `true`. */
  doc?: boolean
  /** Deletes the room in the app's database. Without it, the rule for a deleted room is skipped. */
  deleteRoom?(room: string): Eventually<unknown>
  /** Without it, the rules of the turn are skipped. */
  turn?: TurnCheck
  /** How to call the API. A handler works here, with no server at all. */
  fetch?(request: Request): Promise<Response>
}

export interface Check {
  api: Api
  mode: "api" | "embedded"
  /** A new room. */
  room(): Promise<string>
  conversation: string
  /** The block of `conversation`. */
  chat: Block
  /** What the API keeps: the doc, if it has one, and then the conversation. */
  blocks: readonly [Block, ...Block[]]
  cast: Cast
  /** The time before the first entry, in ms. */
  since: number
  deleteRoom: CheckOptions["deleteRoom"]
  turn: TurnCheck | undefined
}

export interface Rule {
  name: string
  /** What the API must do. */
  what: string
  prove(check: Check): Promise<void>
}

/** For a rule that only the doc has. */
export function needDoc({ blocks }: Check) {
  if (!blocks.includes(DOC))
    throw new Skip("`doc` is `false`: the API keeps only conversations")
}
