import { RelayProvider } from "@netunolabs/relay-client/react"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { askTicket, visit } from "./visit.ts"
import { Workspace } from "./workspace.tsx"

const root = document.getElementById("root")
if (!root) throw new Error("missing #root")

createRoot(root).render(
  <StrictMode>
    <RelayProvider person={visit.person} ticket={askTicket}>
      <Workspace />
    </RelayProvider>
  </StrictMode>,
)
