import type { Relay, Written } from "@netunolabs/relay-server"
import { editDoc } from "@netunolabs/relay-server/doc"
import * as Y from "yjs"
import { type Levels, permit } from "./access.ts"

export interface AgentEdit {
  room: string
  agent: string
  name: string
  /** Who asked: the agent may only do what this person may do. */
  by: string
  /** The editor version whose blocks this API knows. */
  editor: number
  /** Repeated, it is the same request, and writes only once. */
  op?: string
  /** The field of the doc it writes in. */
  field?: string
  change(body: Y.XmlFragment): void
}

export function paragraph(text: string): Y.XmlElement {
  const block = new Y.XmlElement("paragraph")
  block.insert(0, [new Y.XmlText(text)])
  return block
}

/** An agent changes a doc. Throws `Denied` without permission, and `RelayError` when refused. */
export async function editAsAgent(
  { access, relay }: { access: Levels; relay: Relay },
  ask: AgentEdit,
): Promise<Written> {
  const { room, agent, name, by, editor, op, field = "default", change } = ask
  const iat = await permit(access, room, agent, by)
  const edit = {
    actor: agent,
    by,
    name,
    iat,
    editorVersion: editor,
    ...(op ? { op } : {}),
  }
  return editDoc(relay.room(room), edit, (doc) =>
    change(doc.getXmlFragment(field)),
  )
}
