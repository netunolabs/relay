import { useDocField } from "@netunolabs/relay-client/react/doc"
import { useDocExtension } from "@netunolabs/relay-client/tiptap"
import { type Editor, mergeAttributes, Node } from "@tiptap/core"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { useEffect } from "react"
import { colorOf, EDITOR, visit } from "./visit.ts"

/** The block that only the new editor knows. */
const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "inline*",
  parseHTML: () => [{ tag: "aside" }],
  renderHTML: ({ HTMLAttributes }) => [
    "aside",
    mergeAttributes(HTMLAttributes),
    0,
  ],
})

const TOOLS: [label: string, run: (editor: Editor) => unknown][] = [
  ["Heading", (e) => e.chain().focus().toggleHeading({ level: 2 }).run()],
  ["Bold", (e) => e.chain().focus().toggleBold().run()],
  ["List", (e) => e.chain().focus().toggleBulletList().run()],
  ["Undo", (e) => e.commands.undo()],
  ["Redo", (e) => e.commands.redo()],
]
const NEW: typeof TOOLS = [
  [
    "Callout",
    (e) => e.chain().focus().toggleNode("callout", "paragraph").run(),
  ],
]

interface FieldEditorProps {
  field: string
  label: string
  /** Hands the editor to the panel around it, which uses it to put unmerged text back. */
  onEditor(field: string, editor: Editor | null): void
}

/** One field of the doc, with its own editor. */
export function FieldEditor({ field, label, onEditor }: FieldEditorProps) {
  const shared = useDocExtension(field, { color: colorOf(visit.person) })
  const { isReady } = useDocField(field)
  const editor = useEditor({
    extensions: [
      // The undo of a plain editor would also undo what other people wrote.
      StarterKit.configure({ undoRedo: false }),
      shared,
      ...(visit.editor >= EDITOR ? [Callout] : []),
    ],
    editorProps: { attributes: { "aria-label": label } },
  })
  // The editor knows more than the room: it also stops at a block that it does not know.
  const isEditable = useEditorState({
    editor,
    selector: ({ editor }) => editor.isEditable,
  })
  useEffect(() => {
    onEditor(field, editor)
    return () => onEditor(field, null)
  }, [field, editor, onEditor])
  const tools = visit.editor >= EDITOR ? [...TOOLS, ...NEW] : TOOLS
  return (
    <section aria-label={label} aria-busy={!isReady}>
      <h3>{label}</h3>
      <div className="tools">
        {tools.map(([name, run]) => (
          <button
            key={name}
            type="button"
            disabled={!isEditable}
            // The focus stays in the text: someone who is typing loses no character.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run(editor)}
          >
            {name}
          </button>
        ))}
      </div>
      <EditorContent editor={editor} />
    </section>
  )
}
