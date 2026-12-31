import type * as Relay from "@netunolabs/relay-client"
import type * as Doc from "@netunolabs/relay-client/doc"
import type * as Tiptap from "@tiptap/react"
import type Kit from "@tiptap/starter-kit"
import type * as React from "react"
import type * as Yjs from "yjs"

/** What a piece of a page finds around it, besides the public names of the client. */
declare global {
  const client: Relay.RelayClient
  const room: Relay.Room
  const doc: Doc.DocProvider
  const memo: typeof React.memo
  const useCallback: typeof React.useCallback
  const useEffect: typeof React.useEffect
  const useMemo: typeof React.useMemo
  const useRef: typeof React.useRef
  const useState: typeof React.useState
  const EditorContent: typeof Tiptap.EditorContent
  const useEditor: typeof Tiptap.useEditor
  const StarterKit: typeof Kit
  const Y: typeof Yjs
}
