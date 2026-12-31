import { RelayRoom, useRoom } from "@netunolabs/relay-client/react"
import { useEffect } from "react"
import { pageRoom, workspaceRoom } from "../src/api/tree.ts"
import { ConversationPanel } from "./conversation-panel.tsx"
import { DocPanel } from "./doc-panel.tsx"
import { Lobby } from "./lobby.tsx"
import { Sidebar } from "./sidebar.tsx"
import { useTree } from "./use-tree.ts"
import { type Place, usePlace, visit } from "./visit.ts"

const ATOMS = ["horizontalRule"]

function Layout({ page, open }: Place) {
  const tree = useTree()
  const room = useRoom()
  useEffect(() => {
    room.share({ page })
  }, [page, room])
  const title = tree.nodes.find((n) => n.id === page)?.name ?? page
  return (
    <div className="shell">
      <Sidebar tree={tree} page={page} open={open} />
      <RelayRoom
        // Another page is another room, with other editors.
        key={page}
        id={pageRoom(visit.workspace, page)}
        initialPresence={{ isAway: false }}
        editorVersion={visit.editor}
        atoms={ATOMS}
      >
        <div>
          <Lobby title={title} />
          <main>
            <DocPanel />
            <div className="conversations">
              <ConversationPanel conversation="general" title="Conversation" />
              <ConversationPanel conversation="help" title="Help" />
            </div>
          </main>
        </div>
      </RelayRoom>
    </div>
  )
}

/** The room of the workspace stays open all the time. Only the room of the page changes, inside it. */
export function Workspace() {
  const place = usePlace()
  return (
    <RelayRoom
      id={workspaceRoom(visit.workspace)}
      initialPresence={{ page: place.page }}
    >
      <Layout {...place} />
    </RelayRoom>
  )
}
