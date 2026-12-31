import { cn } from "cn"
import * as React from "react"

import { ChaosPanel } from "./chaos/panel.tsx"
import { Calls } from "./lists/calls.tsx"
import { Frames } from "./lists/frames.tsx"
import { Logs } from "./lists/logs.tsx"
import { Metrics } from "./lists/metrics.tsx"
import { Loading } from "./parts/notes.tsx"
import { Room } from "./room/room.tsx"
import { Sidebar } from "./shell/sidebar.tsx"
import {
  focusChaosButton,
  LostStrip,
  ProductionStrip,
  TopBar,
} from "./shell/top-bar.tsx"
import { FirstRoom, NoStart } from "./shell/welcome.tsx"
import { type RelayView, staleAim, useAddress } from "./state/address.ts"
import { useHas, useLive } from "./state/react.ts"
import { useRelayViews } from "./state/views.ts"
import { SEARCH } from "./timeline/toolbar.tsx"

const TITLE: Record<RelayView, string> = {
  frames: "Frames of every room",
  calls: "Calls of every room",
  logs: "Worker logs",
  metrics: "Worker metrics",
}

const VIEWS: Record<RelayView, React.ComponentType> = {
  frames: Frames,
  calls: Calls,
  logs: Logs,
  metrics: Metrics,
}

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest("input, textarea, [contenteditable]") !== null

/** `/` goes to the search of the open list or, if it has none, to the search of the rooms. */
function focusSearch(event: KeyboardEvent) {
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)
    return
  if (isTyping(event.target)) return
  const field =
    document.querySelector<HTMLInputElement>(`main [${SEARCH}]`) ??
    document.querySelector<HTMLInputElement>(`[${SEARCH}]`)
  if (!field) return
  event.preventDefault()
  field.focus()
  field.select()
}

/** Another `start` counts from zero: the row and the tab in the URL were of the one before. */
function useFreshStart() {
  const { place, adjust } = useAddress()
  const { aim } = place
  const at = useLive(({ status }) => status?.at)
  const before = React.useRef(at)
  React.useEffect(() => {
    if (before.current !== undefined && before.current !== at)
      adjust({ open: null, line: null, aim: staleAim(aim) })
    before.current = at
  }, [at, aim, adjust])
}

/** With no rooms, the list of frames teaches how to open the first one. */
function Relay() {
  const { view } = useRelayViews()
  const url = useLive(({ status }) => status?.url ?? "")
  const isBare = useLive(
    ({ rooms, frames, status }) =>
      status?.place === "local" && rooms?.length === 0 && !frames.rows.length,
  )
  if (!view) return <main className="flex-1" />
  const View = VIEWS[view]
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <h2 className="flex h-10 shrink-0 items-center border-b px-3 text-[13px] font-medium">
        {TITLE[view]}
      </h2>
      {isBare && view === "frames" ? (
        <FirstRoom url={url} />
      ) : (
        <View key={view} />
      )}
    </main>
  )
}

export function App() {
  const { place, adjust } = useAddress()
  useFreshStart()
  const link = useLive((state) => state.link)
  const status = useLive((state) => state.status)
  const canProvoke = useHas("chaos")
  React.useEffect(() => {
    window.addEventListener("keydown", focusSearch)
    return () => window.removeEventListener("keydown", focusSearch)
  }, [])
  if (!status)
    return (
      <div className="flex h-full">
        {link === "lost" ? <NoStart /> : <Loading>Opening…</Loading>}
      </div>
    )
  const isCloud = status.place === "cloud"
  return (
    <div
      className={cn("flex h-full flex-col", isCloud && "[--time-col:6.25rem]")}
    >
      <TopBar status={status} />
      {isCloud && <ProductionStrip url={status.url} />}
      {link === "lost" && <LostStrip isCloud={isCloud} />}
      <div className="relative flex min-h-0 flex-1">
        <Sidebar />
        {place.room ? <Room room={place.room} /> : <Relay />}
        {place.chaos && canProvoke && (
          <ChaosPanel
            onClose={() => {
              focusChaosButton()
              adjust({ chaos: false })
            }}
          />
        )}
      </div>
    </div>
  )
}
