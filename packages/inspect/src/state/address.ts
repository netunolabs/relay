import * as React from "react"

import type { FrameRow, Shelf } from "../api/protocol.ts"

/** The views of a room. Frames and calls can also be seen for every room. */
export const ROOM_VIEWS = [
  "people",
  "content",
  "frames",
  "calls",
  "sql",
] as const
/** What to see with no room open. */
export const RELAY_VIEWS = ["frames", "calls", "logs", "metrics"] as const

export type RoomView = (typeof ROOM_VIEWS)[number]
export type RelayView = (typeof RELAY_VIEWS)[number]
export type View = RoomView | RelayView

/** What filters the list of the open view, and what is open in it. */
export interface Filters {
  q: string
  /** Frame types, call routes or log events. Empty does not filter. */
  types: readonly string[]
  person: string | null
  line: string | null
  way: FrameRow["way"] | null
  level: string | null
  /** The `n` of the open row. */
  open: number | null
}

/** Where the screen is. All of it goes in the URL: a link shows the same thing to whoever opens it. */
export interface Place extends Filters {
  room: string | null
  view: View
  /** The block open in the content. */
  block: string | null
  shelf: Shelf
  sql: string
  /** Whether the panel of faults is open. */
  chaos: boolean
  /** The tab that faults hit. `null` is every tab of the room. */
  aim: string | null
}

const NO_FILTERS: Filters = {
  ...{ q: "", types: [], person: null, line: null },
  ...{ way: null, level: null, open: null },
}

const START: Place = {
  ...{ room: null, view: "frames", ...NO_FILTERS },
  ...{ block: null, shelf: "room", sql: "", chaos: false, aim: null },
}

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T =>
  list.includes(v as T)

/** Reads the URL. An invalid value falls back to what the screen shows when it opens. */
export function placeOf(search: string): Place {
  const asked = new URLSearchParams(search)
  const room = asked.get("room") || null
  const view = asked.get("view")
  const [views, usual] = room
    ? ([ROOM_VIEWS, "people"] as const)
    : ([RELAY_VIEWS, "frames"] as const)
  const way = asked.get("way")
  const open = Number(asked.get("open"))
  return {
    room,
    view: isIn<View>(views, view) ? view : usual,
    q: asked.get("q") ?? "",
    types: asked.get("type")?.split(",").filter(Boolean) ?? [],
    person: asked.get("person") || null,
    line: asked.get("line") || null,
    way: way === "sent" || way === "received" ? way : null,
    level: asked.get("level") || null,
    open: Number.isSafeInteger(open) && open > 0 ? open : null,
    block: asked.get("block") || null,
    shelf: asked.get("shelf") === "archive" ? "archive" : "room",
    sql: asked.get("sql") ?? "",
    chaos: asked.has("chaos"),
    aim: asked.get("aim") || null,
  }
}

/** The query of a place, only with what differs from what the screen shows when it opens. */
export function searchOf(place: Place): string {
  const { room, view, q, types, person, line, way, level, open } = place
  const { block, shelf, sql, chaos, aim } = place
  const usual = room ? "people" : "frames"
  const said: [string, string | number | null][] = [
    ["room", room],
    ["view", view === usual ? null : view],
    ["type", types.join(",")],
    ["person", person],
    ["line", line],
    ["way", way],
    ["level", level],
    ["q", q],
    ["open", open],
    ["block", block],
    ["shelf", shelf === "room" ? null : shelf],
    ["sql", sql],
    ["chaos", chaos ? "1" : null],
    ["aim", aim],
  ]
  const search = new URLSearchParams()
  for (const [name, value] of said) if (value) search.set(name, String(value))
  return search.size ? `?${search}` : ""
}

/** Another room or another view: the filters were of the list before. */
export function moved(from: Place, to: { room?: string | null; view?: View }) {
  const room = to.room === undefined ? from.room : to.room
  const view = to.view ?? from.view
  const { chaos } = from
  // With no room open, the aim is already one tab: dropping it would widen the target to the whole room.
  const aim = !from.room || room === from.room ? from.aim : null
  return placeOf(searchOf({ ...START, room, view, chaos, aim }))
}

const BEFORE = " from before"

/** Another `start` gives the same ids to other tabs: the aim must not match any of them. */
export const staleAim = (aim: string | null) =>
  aim && !aim.endsWith(BEFORE) ? aim + BEFORE : aim

/** Chrome ignores more than 200 changes of the URL in 10 s, and a held key gets there. */
const WRITE_MS = 100

const listeners = new Set<() => void>()
/** The URL follows right behind: waiting for it would stall on a held key. */
let now = placeOf(window.location.search)
let writing: ReturnType<typeof setTimeout> | undefined

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function show(place: Place) {
  now = place
  for (const listener of listeners) listener()
}

function forgetToWrite() {
  clearTimeout(writing)
  writing = undefined
}

function write(how: "pushState" | "replaceState") {
  forgetToWrite()
  const url = `${window.location.pathname}${searchOf(now)}`
  window.history[how](null, "", url)
}

window.addEventListener("popstate", () => {
  forgetToWrite()
  show(placeOf(window.location.search))
})

export interface Address {
  place: Place
  /** Opens another room or another view. The back button undoes it. */
  go: (to: { room?: string | null; view?: View } & Partial<Filters>) => void
  /** Changes what is filtered or open here, and adds nothing to the history. */
  adjust: (change: Partial<Place>) => void
}

function go({ room, view, ...filters }: Parameters<Address["go"]>[0]) {
  const to = {
    ...(room === undefined ? {} : { room }),
    ...(view === undefined ? {} : { view }),
  }
  // What is still to write belongs to the history entry left behind.
  if (writing) write("replaceState")
  show({ ...moved(now, to), ...filters })
  write("pushState")
}

function adjust(change: Partial<Place>) {
  show({ ...now, ...change })
  writing ??= setTimeout(() => write("replaceState"), WRITE_MS)
}

export function useAddress(): Address {
  const place = React.useSyncExternalStore(subscribe, () => now)
  return { place, go, adjust }
}
