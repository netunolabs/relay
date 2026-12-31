import type { UnmergedText } from "@netunolabs/relay-client/doc"
import { useDoc, useUnmergedText } from "@netunolabs/relay-client/react/doc"
import type { Editor } from "@tiptap/core"
import { useCallback, useState } from "react"
import { FieldEditor } from "./editor.tsx"
import { BLOCKED, statusLabel, UNMERGED } from "./labels.ts"

const FIELDS = [
  ["default", "Main text"],
  ["notes", "Notes"],
] as const

type Editors = Record<string, Editor | null>

function Unmerged({ editors }: { editors: Editors }) {
  const { unmerged, discard } = useUnmergedText()
  if (!unmerged.length) return null

  const putBack = ({ id, field, blocks }: UnmergedText) => {
    const editor = editors[field ?? "default"]
    const before = editor?.state.doc
    editor?.commands.insertContentAt(before?.content.size ?? 0, blocks)
    // The command says yes even when the editor is locked and nothing goes in.
    if (editor?.state.doc !== before) void discard(id)
  }

  return (
    <section aria-label="Unmerged text" className="unmerged">
      <h3>This did not get into the doc</h3>
      <ul>
        {unmerged.map((one) => (
          <li key={one.id}>
            <p className="hint">Reason: {UNMERGED[one.why]}.</p>
            <pre>{one.text.slice(0, 500)}</pre>
            <button type="button" onClick={() => putBack(one)}>
              Put at the end of the doc
            </button>
            <button type="button" onClick={() => void discard(one.id)}>
              Discard
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The two fields of the doc, and the text that did not get into them. */
export function DocPanel() {
  const { status, blocked, hasCopy } = useDoc()
  const [editors, setEditors] = useState<Editors>({})
  const keep = useCallback(
    (field: string, editor: Editor | null) =>
      setEditors((all) => ({ ...all, [field]: editor })),
    [],
  )
  return (
    <section aria-label="Doc">
      <h2>Doc</h2>
      <p className="bar">
        <span role="status" aria-label="Doc connection">
          {statusLabel(status)}
        </span>
      </p>
      {!hasCopy && (
        <p className="notice">
          This browser keeps no copy: with no connection, what you write is lost
          when you close the tab.
        </p>
      )}
      {blocked && (
        <p className="notice" role="alert">
          {BLOCKED[blocked]}
        </p>
      )}
      <Unmerged editors={editors} />
      {FIELDS.map(([field, label]) => (
        <FieldEditor key={field} field={field} label={label} onEditor={keep} />
      ))}
    </section>
  )
}
