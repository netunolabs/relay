import {
  conversationBlock,
  questionsOf,
  type TurnLine,
  type TurnRefusal,
  type TurnRequest,
} from "@netunolabs/relay-server"
import { canWrite } from "./access.ts"
import type { Office } from "./callbacks.ts"

/** An agent answers what it was asked, or the API says why not. */
export async function answer(
  office: Office,
  request: TurnRequest,
  signal: AbortSignal,
): Promise<AsyncIterable<TurnLine> | TurnRefusal> {
  const { access, store, cast, runs } = office
  const {
    room,
    conversation,
    turn,
    agent,
    by,
    messages: fresh,
    after,
  } = request
  // Nobody listens any more to an answer that is already a message.
  for (const { id } of fresh) runs.stop(id)
  const may = await canWrite(access, room, agent, by)
  if (
    !may ||
    (await store.deletedAt(room, conversationBlock(conversation))) !== null
  )
    return { code: "not_found" }
  const started = runs.resume(turn, signal, after)
  if (started) return started
  if (after !== undefined) return { code: "lost" }
  // Whoever keeps the room may already have what came after the first of these.
  const before = await office.history(room, conversation, fresh[0]?.seq)
  const messages = [...before, ...fresh]
  const asked = new Set(questionsOf(request))
  const questions = messages.filter(({ id }) => asked.has(id))
  // Last: what failed after this would have no second chance.
  if (!(await store.claim(turn)))
    return runs.resume(turn, signal) ?? { code: "repeated" }
  return runs.start(request, signal, (signal) =>
    cast.answer({ agent, by, messages, questions, signal }),
  )
}
