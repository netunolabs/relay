import "./index.css"

import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { api } from "./api/client.ts"
import { LIVE } from "./api/protocol.ts"
import { App } from "./app.tsx"
import { applySavedTheme } from "./shell/theme.tsx"
import { SessionContext } from "./state/react.ts"
import { Session } from "./state/session.ts"

applySavedTheme()

const session = new Session({
  api,
  open: () => {
    const url = new URL(LIVE, window.location.href)
    url.protocol = url.protocol.replace("http", "ws")
    return new WebSocket(url)
  },
})
void session.start()

const root = document.getElementById("root")
if (root)
  createRoot(root).render(
    <StrictMode>
      <SessionContext.Provider value={session}>
        <App />
      </SessionContext.Provider>
    </StrictMode>,
  )
