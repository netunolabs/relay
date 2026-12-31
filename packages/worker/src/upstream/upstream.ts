import type {
  Block,
  BlockState,
  Message,
  SnapshotAnswer,
  SnapshotCall,
  SyncAnswer,
  SyncBatch,
  TurnRequest,
} from "@netunolabs/relay-contract"
import { causeOf } from "../telemetry.ts"

/** Who keeps a room and rebuilds it. What fails, throws: `UpstreamError.of` says what it was. */
export interface Upstream {
  /** What it has of the block. What nobody used comes back empty, and `null` only means deleted. */
  state(block: Block): Promise<BlockState | null>
  sync(batch: SyncBatch): Promise<SyncAnswer>
  snapshot(call: SnapshotCall): Promise<SnapshotAnswer>
  /** The request to an agent, which answers bit by bit. */
  turn(request: TurnRequest, signal: AbortSignal): Promise<Response>
  /**
   * The agents the conversation calls. Absent where the app already saved them before it calls
   * the room.
   */
  setAgents?(conversation: string, agents: string[]): Promise<void>
  /** Deletes a block, or the whole room, forever. Absent where the app already deleted it. */
  erase?(at: number, block?: Block): Promise<void>
  /** In the order of the conversation. Absent where the app has its own messages. */
  history?(
    conversation: string,
    before?: number,
    max?: number,
  ): Promise<Message[]>
}

/** The upstream did not answer, or its answer is invalid. */
export class UpstreamError extends Error {
  /** For the metric: the status, if there was one. */
  readonly outcome: number | "unreachable"

  constructor(outcome: UpstreamError["outcome"], reason: string) {
    super(reason)
    this.outcome = outcome
  }

  /** For the log. It never carries the response body, which may quote what the room sent. */
  get reason(): string {
    return this.message
  }

  static of(this: void, e: unknown): UpstreamError {
    if (e instanceof UpstreamError) return e
    return new UpstreamError("unreachable", causeOf(e))
  }
}

const lost = () =>
  Promise.reject(new UpstreamError("unreachable", "no upstream"))

/** Nobody answers: the room keeps trying until someone fixes the config. */
export const NOWHERE: Upstream = {
  state: lost,
  sync: lost,
  snapshot: lost,
  turn: lost,
}
