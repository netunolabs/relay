import { act, render } from "@testing-library/react"
import type { Editor, Extensions, FocusPosition } from "@tiptap/core"
import { EditorContent, useEditor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { yUndoPluginKey } from "@tiptap/y-tiptap"
import { type ReactNode, StrictMode, useEffect } from "react"
import type * as Y from "yjs"
import {
  type RelayClient,
  type RelayIssue,
  type Room,
  TicketError,
} from "../src/index.ts"
import {
  RelayProvider,
  RelayRoom,
  useRelayClient,
  useRoom,
} from "../src/react/index.ts"
import { useDocSession } from "../src/react/use-doc-session.ts"
import {
  type DocExtensionOptions,
  useDocExtension,
} from "../src/tiptap/index.ts"
import { type FakeRoom, FIELD, LATENCY, Wire } from "./doc-room.ts"
import { pass, until } from "./doc-tab.ts"

/** An editor's field, and its options. */
interface FieldOptions extends DocExtensionOptions {
  field?: string
}

export interface ScreenOptions {
  /** One editor per field. */
  fields?: FieldOptions[]
  extensions?: Extensions
  editorVersion?: number
  strict?: boolean
  autofocus?: FocusPosition
}

// jsdom does not measure text, and ProseMirror measures where the cursor is to show it.
const box = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }
Object.assign(Range.prototype, {
  getClientRects: () => [box],
  getBoundingClientRect: () => box,
})

let tabs = 0

/** A real tab in React, with the real editor in each field. */
export class Screen {
  readonly person: string
  readonly issues: RelayIssue[] = []
  /** Every one that was created: in strict mode, one of them dies. */
  readonly born: Editor[] = []
  readonly editors = new Map<string, Editor>()
  client: RelayClient | null = null
  inside: Room | null = null
  session: ReturnType<typeof useDocSession> | null = null
  room: FakeRoom
  options: ScreenOptions
  asked = 0
  private readonly id = `s${tabs++}`
  private readonly shown: ReturnType<typeof render>

  constructor(room: FakeRoom, name: string, options: ScreenOptions = {}) {
    this.room = room
    this.person = `user:${name}`
    this.options = options
    this.shown = render(this.draw())
  }

  static async open(room: FakeRoom, name: string, options?: ScreenOptions) {
    const screen = new Screen(room, name, options)
    await screen.until(() => screen.editor.isEditable, `${name} can write`)
    return screen
  }

  get names(): string[] {
    const { fields = [{ field: FIELD }] } = this.options
    return fields.map(({ field = "default" }) => field)
  }

  /** The editor of the first field. */
  get editor(): Editor {
    return this.in(this.names[0] ?? "")
  }

  in(field: string): Editor {
    const editor = this.editors.get(field)
    if (!editor) throw new Error(`no editor in ${field}`)
    return editor
  }

  get wires(): Wire[] {
    return Wire.all.filter(({ tab }) => tab === this.id)
  }

  get wire(): Wire {
    const wire = this.wires.at(-1)
    if (!wire) throw new Error("no wire")
    return wire
  }

  get doc(): Y.Doc {
    const doc = this.session?.get().doc
    if (!doc) throw new Error("no doc")
    return doc
  }

  get text(): string {
    return this.editor.getText({ blockSeparator: "\n" })
  }

  get history(): Y.UndoManager {
    const state = yUndoPluginKey.getState(this.editor.state)
    if (!state) throw new Error("no history")
    return state.undoManager
  }

  /** Other people's cursors seen here. */
  carets(field = this.names[0] ?? ""): { name: string; color: string }[] {
    const all = this.in(field).view.dom.querySelectorAll<HTMLElement>(
      ".collaboration-carets__label",
    )
    return [...all].map((label) => ({
      name: label.textContent ?? "",
      color: label.style.backgroundColor,
    }))
  }

  /** Writes where the cursor is, like someone typing. */
  type(text: string, field = this.names[0] ?? "") {
    const { view } = this.in(field)
    act(() => {
      for (const letter of text) {
        const { from, to } = view.state.selection
        const isHeard = view.someProp("handleTextInput", (hear) =>
          hear(view, from, to, letter, () => view.state.tr),
        )
        if (!isHeard) view.dispatch(view.state.tr.insertText(letter))
      }
    })
  }

  press(key: string, how: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      ...{ key, bubbles: true, cancelable: true },
      ...how,
    })
    act(() => {
      this.editor.view.dom.dispatchEvent(event)
    })
    return event
  }

  run<T>(work: (editor: Editor) => T, field = this.names[0] ?? ""): T {
    let result: { it: T } | null = null
    act(() => {
      result = { it: work(this.in(field)) }
    })
    if (!result) throw new Error("did not run")
    return (result as { it: T }).it
  }

  redraw(options: ScreenOptions = {}, room = this.room) {
    this.options = { ...this.options, ...options }
    this.room = room
    this.shown.rerender(this.draw())
  }

  leave() {
    this.shown.unmount()
  }

  until(check: () => unknown, what: string) {
    return act(() => until(check, what))
  }

  sees(text: string) {
    return this.until(
      () => this.text === text,
      `${this.person} sees "${text}", not "${this.text}"`,
    )
  }

  /** Until the room has everything this tab wrote. */
  saves() {
    const { session } = this
    return this.until(() => session?.get().save === "saved", "saves")
  }

  private draw(): ReactNode {
    const { room, person, options } = this
    const { fields = [{ field: FIELD }], editorVersion = 1 } = options
    const page = (
      <RelayProvider person={person} graceMs={50} ticket={() => this.ticket()}>
        <RelayRoom id={room.name} editorVersion={editorVersion}>
          <Inside screen={this} />
          {fields.map((options, i) => (
            <Field
              // biome-ignore lint/suspicious/noArrayIndexKey: the editor is the same when the field changes.
              key={i}
              screen={this}
              options={options}
            />
          ))}
        </RelayRoom>
      </RelayProvider>
    )
    return options.strict ? <StrictMode>{page}</StrictMode> : page
  }

  private async ticket() {
    this.asked++
    await new Promise((done) => setTimeout(done, LATENCY))
    const { room, person, id } = this
    const access = room.access.get(person) ?? "write"
    if (access !== "write" && access !== "read") throw new TicketError(access)
    const ticket = [person, access, id].join("|")
    const grant = { ticket, url: "wss://relay.test", room: room.name }
    return { ...grant, level: access } as const
  }
}

function Inside({ screen }: { screen: Screen }) {
  const client = useRelayClient()
  const room = useRoom()
  const session = useDocSession()
  useEffect(() => {
    screen.client = client
    screen.inside = room
    screen.session = session
    return room.onIssue.add((issue) => screen.issues.push(issue))
  }, [screen, client, room, session])
  return null
}

function Field({
  screen,
  options: { field = "default", ...options },
}: {
  screen: Screen
  options: FieldOptions
}) {
  const extension = useDocExtension(field, options)
  const { extensions = [], autofocus = false } = screen.options
  const editor = useEditor({
    autofocus,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      extension,
      ...extensions,
    ],
    onBeforeCreate: ({ editor }) => {
      screen.born.push(editor)
    },
  })
  useEffect(() => {
    screen.editors.set(field, editor)
    return () => {
      screen.editors.delete(field)
    }
  }, [screen, field, editor])
  return <EditorContent editor={editor} />
}

/** Passes the time with React watching. */
export const wait = (ms: number) => act(() => pass(ms))
