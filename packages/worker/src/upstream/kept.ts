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
import type { Archive } from "../archive/archive.ts"
import { messageOf } from "../conversation/store.ts"
import { refusal } from "../room/refusal.ts"
import type { Remote } from "./remote.ts"
import { type Upstream, UpstreamError } from "./upstream.ts"

/** The `Archive` next to the room. The agents live somewhere else, or nowhere. */
export class Kept implements Upstream {
  private readonly archive: DurableObjectStub<Archive>
  private readonly agents: Remote | null

  constructor(archive: DurableObjectStub<Archive>, agents: Remote | null) {
    this.archive = archive
    this.agents = agents
  }

  async state(block: Block): Promise<BlockState | null> {
    // The RPC types turn every tuple into a loose array.
    return (await this.archive.state(block)) as BlockState | null
  }

  async sync(batch: SyncBatch): Promise<SyncAnswer> {
    return await this.archive.sync(batch)
  }

  async snapshot(call: SnapshotCall): Promise<SnapshotAnswer> {
    const { upto, data, editor } = call
    const answer = await this.archive.snapshot({ upto, data, editor })
    if (!answer)
      throw new UpstreamError(409, "the snapshot is ahead of the entries")
    return answer
  }

  // A request that fails is repeated. A refusal ends the answer at once, and the screen knows why.
  async turn(request: TurnRequest, signal: AbortSignal): Promise<Response> {
    return this.agents?.turn(request, signal) ?? refusal("disabled")
  }

  async setAgents(conversation: string, agents: string[]) {
    await this.archive.setAgents(conversation, agents)
  }

  async erase(at: number, block?: Block) {
    await this.archive.erase(at, block)
  }

  async history(
    conversation: string,
    before?: number,
    max?: number,
  ): Promise<Message[]> {
    const entries = await this.archive.messages(conversation, before, max)
    return entries.flatMap((entry) => messageOf(entry) ?? [])
  }
}
