import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import * as samples from "../../cli/src/inspect/examples.ts"
import {
  ACT_HEADER,
  type CallRow,
  type FrameRow,
  type LineRow,
  type LiveMessage,
  type Panel,
  type RoomRow,
} from "../src/api/protocol.ts"
import { CATALOG } from "../src/chaos/catalog.ts"
import { frameAt, framesUpTo, passes, stage, stopTimers } from "./stage.tsx"

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(button(name)))

describe("what wakes a room", () => {
  it("is not opening it: the presence waits for someone to ask", async () => {
    const { routes } = await stage({ at: "?room=room" })
    expect(screen.getByText(/wakes the room/)).toBeTruthy()
    expect(routes()).not.toContain("GET /rooms/room/people")
    await press("Read the presence")
    expect(routes()).toContain("GET /rooms/room/people")
    expect(await screen.findByText("Echo")).toBeTruthy()
  })

  it("is reading the content, and before that the screen shows what is on disk", async () => {
    const { routes } = await stage({ at: "?room=room&view=content&block=doc" })
    expect(screen.getByText("Doc")).toBeTruthy()
    const woke = routes().filter((it) => /info|doc|conversations/.test(it))
    expect(woke).toEqual([])
    await press("Read the content")
    expect(await screen.findByText("Hello, world")).toBeTruthy()
  })
})

it("the nodes of the doc say where a link leads", async () => {
  const [field] = samples.doc.fields
  const link = { text: "here", marks: { link: { href: "https://a.b" } } }
  const doc = { ...samples.doc, fields: [{ ...field, nodes: [link] }] }
  await stage({
    at: "?room=room&view=content",
    answers: { "GET /rooms/room/doc": doc },
  })
  await press("Read the content")
  const nodes = await screen.findByRole("radio", { name: "Nodes" })
  await act(async () => nodes.click())
  expect(screen.getByText('link href="https://a.b"')).toBeTruthy()
})

describe("following a room", () => {
  const [frame] = framesUpTo(500, 500)
  const [call] = samples.calls
  const sync = { ...call, n: 90, totalMs: 5 } as CallRow
  const reads = async (message: LiveMessage) => {
    const { routes, hear } = await stage({ at: "?room=room&view=content" })
    stopTimers()
    await press("Read the content")
    await act(async () => fireEvent.click(screen.getByRole("switch")))
    // Turning it on already reads once.
    await passes(400)
    const count = () => routes().filter((it) => it.endsWith("/info")).length
    const before = count()
    await hear(message)
    await passes(400)
    vi.useRealTimers()
    return count() - before
  }

  it("reads again after each frame that changes something", async () => {
    expect(await reads({ t: "frames", rows: [frame as FrameRow] })).toBe(1)
  })

  it("reads again when the room delivers, which shows in no frame", async () => {
    expect(await reads({ t: "calls", rows: [sync] })).toBe(1)
  })

  it("keeps the content while the start is down, and still follows when it comes back", async () => {
    const { said, hear, restart } = await stage({
      at: "?room=room&view=content",
    })
    const text = () => screen.queryByText("Hello, world")
    const isOn = () => screen.getByRole("switch").getAttribute("aria-checked")
    stopTimers()
    await press("Read the content")
    await act(async () => fireEvent.click(screen.getByRole("switch")))
    const { "GET /rooms/room/doc": doc } = said
    said["GET /rooms/room/doc"] = undefined
    await hear({ t: "frames", rows: [frame as FrameRow] })
    await passes(400)
    expect(text()).toBeTruthy()
    expect(
      screen.getByText(/Reading again failed: This cannot be seen/),
    ).toBeTruthy()
    said["GET /rooms/room/doc"] = doc
    await restart()
    await passes(400)
    expect([Boolean(text()), isOn()]).toEqual([true, "true"])
    expect(screen.queryByText(/Reading again failed/)).toBeNull()
  })

  it("does not read on a ping, nor on a delivery with no answer yet", async () => {
    const ping = { ...frame, type: "ping" } as FrameRow
    expect(await reads({ t: "frames", rows: [ping] })).toBe(0)
    cleanup()
    const open = { ...sync, status: null, ms: null, totalMs: null }
    expect(await reads({ t: "calls", rows: [open] })).toBe(0)
  })
})

it("an answer that arrives does not wipe what the call already showed", async () => {
  const open = { ...samples.call, status: null, ms: null, totalMs: null }
  const { hear, said } = await stage({
    at: "?view=calls&open=1",
    answers: {
      "GET /calls": { rows: [open], hasMore: false },
      "GET /calls/1": { ...open, received: { ...open.received, bytes: 0 } },
    },
  })
  const title = () => screen.getByRole("heading", { name: "Sent" })
  const before = title()
  expect(screen.getByText("Empty.")).toBeTruthy()
  said["GET /calls/1"] = samples.call
  await hear({ t: "calls", rows: [samples.call] })
  await waitFor(() => expect(screen.queryByText("Empty.")).toBeNull())
  expect(title()).toBe(before)
})

it("a query that still runs is not sent again", async () => {
  const { routes } = await stage({ at: "?room=room&view=sql&sql=SELECT+1" })
  const asked = () => routes().filter((it) => it === "POST /sql").length
  const runs = () =>
    fireEvent.keyDown(screen.getByLabelText("Query"), {
      ...{ key: "Enter", ctrlKey: true },
    })
  expect(asked()).toBe(1)
  runs()
  runs()
  fireEvent.click(button("Run"))
  expect(asked()).toBe(2)
  await waitFor(() =>
    expect(button("Run").getAttribute("aria-disabled")).toBeNull(),
  )
  runs()
  expect(asked()).toBe(3)
})

describe("a room that says little about itself", () => {
  const [room] = samples.rooms as [RoomRow]
  const cold = {
    ...{ ...room, heat: "cold" as const, connections: 0 },
    ...{ blocks: [], bytes: 0, archiveBytes: null },
  }

  it("still lets its doc be loaded when it is cold in api mode", async () => {
    const { routes } = await stage({
      at: "?room=room&view=content",
      status: { mode: "api" },
      answers: {
        "GET /rooms": { rooms: [cold], hasMore: false },
        "GET /rooms/room/info": { ...samples.info, blocks: [] },
      },
    })
    expect(screen.queryByText("This room keeps nothing")).toBeNull()
    expect(routes()).not.toContain("GET /rooms/room/doc")
    await press("Read the content")
    expect(await screen.findByText("Hello, world")).toBeTruthy()
  })

  it("says that it keeps nothing when nobody keeps the rooms", async () => {
    await stage({
      at: "?room=room&view=content",
      status: { mode: "none" },
      answers: { "GET /rooms": { rooms: [cold], hasMore: false } },
    })
    expect(screen.getByText("This room keeps nothing")).toBeTruthy()
  })

  it("shows up and does not open without a name, even when there are several", async () => {
    const warned = vi.spyOn(console, "error")
    const nameless = { ...cold, room: "" }
    const rooms = [nameless, room, nameless]
    await stage({ answers: { "GET /rooms": { rooms, hasMore: false } } })
    const list = screen.getByRole("region", { name: "Rooms" })
    expect(within(list).getAllByText("no name")).toHaveLength(2)
    expect(within(list).getAllByRole("button")).toHaveLength(1)
    expect(warned).not.toHaveBeenCalled()
  })
})

describe("what comes from outside", () => {
  const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>'

  it("shows as text: the name of a room, of a person and what was written", async () => {
    const [line] = samples.lines
    const [room] = samples.rooms
    const doc = {
      ...samples.doc,
      fields: [{ field: evil, text: evil, nodes: [] }],
    }
    const { hear } = await stage({
      at: `?room=${encodeURIComponent(evil)}&view=content`,
      answers: {
        "GET /rooms": {
          rooms: [{ ...room, room: evil, heat: "cold" }],
          hasMore: false,
        },
        [`GET /rooms/${evil}/info`]: samples.info,
        [`GET /rooms/${evil}/doc`]: doc,
      },
    })
    if (line) await hear({ t: "lines", lines: [{ ...line, name: evil }] })
    await press("Read the content")
    expect((await screen.findAllByText(evil)).length).toBeGreaterThan(2)
    expect(document.querySelector("img, script")).toBeNull()
  })
})

describe("production", () => {
  const cloud = (...more: Panel[]) => ({
    ...{ place: "cloud" as const, url: "https://relay.example.com" },
    panels: ["rooms", "calls", "metrics", "logs", ...more] as Panel[],
  })
  /** A room as the cloud reports it: only the name, how many and when. */
  const [room] = samples.rooms
  const rooms = [{ ...room, blocks: [], bytes: 0, archiveBytes: null }]
  const answers = { "GET /rooms": { rooms, hasMore: false } }

  it("says what it is, and has no way to provoke anything", async () => {
    const { wires } = await stage({ at: "?chaos=1", status: cloud() })
    expect(screen.getByText(/This is production/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Faults/ })).toBeNull()
    expect(screen.queryByRole("complementary", { name: "Faults" })).toBeNull()
    expect(wires.all).toHaveLength(0)
  })

  it("opens on what it can show, and not on the frames it does not have", async () => {
    await stage({ status: cloud() })
    expect(
      screen.getByRole("heading", { name: "Calls of every room" }),
    ).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Frames" })).toBeNull()
  })

  it("puts the day in each row, which may be from yesterday", async () => {
    const at = new Date(2026, 11, 25, 7, 4, 1).getTime()
    const rows = [{ ...samples.calls[0], at }]
    const answers = { "GET /calls": { rows, hasMore: false } }
    await stage({ status: cloud(), answers })
    expect(screen.getByRole("option").textContent).toContain("Dec 25 07:04:01")
  })

  it("has no column for the URL, which it does not keep, and tells an answer that someone stopped", async () => {
    const provoked = "the answer was stopped"
    const rows = [{ ...samples.calls[0], address: "", provoked }]
    const answers = { "GET /calls": { rows, hasMore: false } }
    await stage({ status: cloud(), answers })
    const list = screen.getByRole("listbox", { name: "Calls" })
    const head = list.previousElementSibling
    expect(head?.textContent).toBe("TimeRouteAnswerRoomTook")
    const [row] = within(list).getAllByRole("option")
    expect(row?.childElementCount).toBe(head?.childElementCount)
    expect(row?.textContent).toContain(`Provoked: ${provoked}`)
    cleanup()
    await stage({ at: "?view=calls" })
    expect(screen.getByText("URL")).toBeTruthy()
  })

  it("opens a call without asking for the bodies, which it does not keep", async () => {
    const { routes } = await stage({ status: cloud() })
    await act(async () => screen.getAllByRole("option")[0]?.click())
    expect(
      screen.getByText(/The cloud does not keep what was sent/),
    ).toBeTruthy()
    expect(routes().filter((it) => it.startsWith("GET /calls/"))).toEqual([])
  })

  it("asks only for the calls of the open room, and says how far back the list goes", async () => {
    const at = new Date(2026, 11, 25, 7, 4, 1).getTime()
    const [call] = samples.calls
    const quiet = { ...call, n: 7, at, room: "room", status: 503 }
    const busy = { ...call, n: 9, room: "full" }
    const { asked } = await stage({
      ...{ at: "?room=room&view=calls", status: cloud() },
      answers: {
        ...answers,
        "GET /calls": (search: URLSearchParams) => ({
          rows: search.get("room") === "room" ? [quiet] : [busy],
          hasMore: true,
        }),
      },
    })
    expect(screen.getAllByRole("option")).toHaveLength(1)
    expect(screen.getByText(/1 row, since Dec 25 07:04:01/)).toBeTruthy()
    await act(async () => screen.getByRole("button", { name: "Calls" }).click())
    expect((await screen.findByRole("option")).textContent).toContain("full")
    const last = asked.findLast(({ route }) => route === "GET /calls")
    expect(last?.search).not.toContain("room")
  })

  it("says if a room has people, and not if it is asleep", async () => {
    const empty = { ...rooms[0], heat: "asleep", connections: 0 }
    await stage({
      ...{ at: "?room=room", status: cloud() },
      answers: { "GET /rooms": { rooms: [empty], hasMore: false } },
    })
    expect(button(/^room/).textContent).toContain("empty")
    expect(document.body.textContent).not.toContain("asleep")
  })

  it("does not deny a room left out of a list that was cut", async () => {
    await stage({
      ...{ at: "?room=other&view=people", status: cloud("people") },
      answers: { "GET /rooms": { rooms, hasMore: true } },
    })
    expect(screen.getByText("1 or more")).toBeTruthy()
    expect(screen.queryByText("This relay has no such room")).toBeNull()
    expect(
      screen.getByText(/There are more rooms than this list shows/),
    ).toBeTruthy()
  })

  it("says what is missing to list the rooms when there are no metrics", async () => {
    await stage({ status: { ...cloud(), panels: ["logs"] } })
    expect(screen.getByText("netuno-relay.json")).toBeTruthy()
    expect(screen.queryByPlaceholderText("Search the rooms")).toBeNull()
    expect(screen.queryByText("--content")).toBeNull()
  })

  it("does not show as zero the disk use it does not report", async () => {
    await stage({ at: "?room=room", status: cloud(), answers })
    expect(button(/^room/).textContent).toContain("ago")
    expect(document.body.textContent).not.toMatch(/0 blocks|0 B/)
  })

  it("does not offer the content without the option, and names it", async () => {
    await stage({ at: "?room=room&view=content", status: cloud(), answers })
    expect(screen.queryByRole("tab", { name: "Content" })).toBeNull()
    expect(screen.getByText("--content")).toBeTruthy()
  })

  it("still waits for someone to ask before it wakes the room, with the option", async () => {
    const { routes } = await stage({
      ...{ at: "?room=room&view=content", answers },
      status: cloud("people", "content"),
    })
    expect(routes()).not.toContain("GET /rooms/room/info")
    await press("Read the content")
    expect(await screen.findByText("Hello, world")).toBeTruthy()
  })
})

describe("the faults", () => {
  it("say how each one differs from the cloud, and which ones are on", async () => {
    await stage({ at: "?room=room&chaos=1" })
    const panel = screen.getByRole("complementary", { name: "Faults" })
    for (const { unlike } of Object.values(CATALOG))
      expect(panel.textContent).toContain(unlike.replaceAll("`", ""))
    const active = within(panel).getByRole("region", { name: "On now" })
    expect(within(active).getAllByRole("listitem")).toHaveLength(
      samples.faults.length,
    )
  })

  it("are split between the ones that disconnect people and the ones that do not", async () => {
    await stage({ at: "?room=room&chaos=1" })
    const names = (title: string) => {
      const group = screen
        .getByRole("heading", { name: title })
        .closest("section")
      if (!group) throw new Error(`missing the group ${title}`)
      return within(group)
        .getAllByRole("heading", { level: 4 })
        .map((it) => it.textContent?.replace(/on$/, ""))
    }
    expect(names("People are disconnected")).toEqual([
      ...["Cut", "Freeze", "Crash the room", "Cool down", "Immediate deploy"],
    ])
    expect(names("Nobody is disconnected")).toEqual([
      ...["Hibernate", "Latency", "API", "Alarm", "Regular deploy"],
    ])
  })

  it("are provoked with the header, and tell what happened", async () => {
    const { asked } = await stage({ at: "?room=room&chaos=1" })
    await press("Hibernate")
    const post = asked.find(({ route }) => route === "POST /chaos")
    expect(post?.body).toEqual({ do: "hibernate", room: "room" })
    expect(post?.headers.has(ACT_HEADER)).toBe(true)
    expect(await screen.findByText(samples.chaos.said)).toBeTruthy()
  })

  const [line] = samples.lines as [LineRow]
  const other = { ...line, id: "c2", name: "Bia" }

  it("do not move from a tab that dropped to the whole room: they lock until someone picks", async () => {
    const { hear } = await stage({ at: "?room=room&chaos=1&aim=c1" })
    const cut = () => button(/^Cut/) as HTMLButtonElement
    expect(cut().disabled).toBe(false)
    await hear({ t: "lines", lines: [other] })
    expect([cut().textContent, cut().disabled]).toEqual(["Cut the tab", true])
    expect((button("Freeze") as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText(/Tab c1 dropped/).length).toBeGreaterThan(0)
  })

  it("keep their target when the list opens the room of the aimed tab", async () => {
    await stage({ at: "?chaos=1&aim=c1" })
    expect(button(/^Cut/).textContent).toBe("Cut the tab")
    await press(/^room/)
    expect(button(/^Cut/).textContent).toBe("Cut the tab")
  })

  it("do not aim at a tab of another room", async () => {
    const { hear } = await stage({ at: "?room=room&chaos=1&aim=c9" })
    const far = { ...line, id: "c9", room: "other" }
    await hear({ t: "lines", lines: [line, far] })
    expect((button(/^Cut/) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText(/Tab c9 is in another room/).length).toBe(3)
  })

  it("do not hit whoever got the same id after another start", async () => {
    const { hear, restart } = await stage({ at: "?room=room&chaos=1&aim=c1" })
    await restart()
    await hear({ t: "lines", lines: [{ ...line, name: "Bia" }] })
    const cut = button(/^Cut/) as HTMLButtonElement
    expect([cut.textContent, cut.disabled]).toEqual(["Cut the tab", true])
  })

  it("say what they hit when they delay and when they freeze", async () => {
    await stage({ at: "?room=room&chaos=1&aim=c1" })
    expect(screen.getAllByText(/tab c1/).length).toBe(2)
  })

  it("keep their aim when the filters of the list are cleared", async () => {
    await stage({ at: "?room=room&view=frames&line=c1&chaos=1&aim=c1" })
    await press("Clear the filters")
    expect(button(/^Cut/).textContent).toBe("Cut the tab")
  })

  it("stay open on the Esc of an open picker, and close on the next one", async () => {
    await stage({ at: "?room=room&chaos=1" })
    const panel = () => screen.queryByRole("complementary", { name: "Faults" })
    const [time] = screen.getAllByRole("combobox", { name: "For how long" })
    if (!time) throw new Error("missing the time limit picker")
    const key = (key: string) =>
      act(async () => {
        fireEvent.keyDown(document.activeElement ?? document.body, { key })
      })
    const isOpen = () => time.getAttribute("aria-expanded") === "true"
    time.focus()
    await key("ArrowDown")
    expect(isOpen()).toBe(true)
    await key("Escape")
    expect([isOpen(), Boolean(panel())]).toEqual([false, true])
    await key("Escape")
    expect(panel()).toBeNull()
  })

  it("take the focus when their panel opens, and give it back when it closes", async () => {
    await stage({ at: "?room=room" })
    const opener = button(/^Faults/)
    opener.focus()
    await press(/^Faults/)
    const panel = screen.getByRole("complementary", { name: "Faults" })
    expect(document.activeElement).toBe(panel)
    await act(async () => void fireEvent.keyDown(panel, { key: "Escape" }))
    expect(document.activeElement).toBe(opener)
  })

  it("leave the focus alone on a page that opens with them", async () => {
    await stage({ at: "?room=room&chaos=1" })
    expect(document.activeElement).toBe(document.body)
  })

  it("cannot be provoked in a room before one is picked", async () => {
    await stage({ at: "?chaos=1" })
    const cut = button(/^Cut/) as HTMLButtonElement
    expect(cut.disabled).toBe(true)
    expect((button("Hibernate") as HTMLButtonElement).disabled).toBe(true)
  })
})

describe("the metrics", () => {
  const metric = (of: string, count: number, outcomes = {}) => ({
    ...{ of, times: 7, count, ms: { mean: 0, most: 0 }, age: 0 },
    ...{ outcomes, at: Date.now() },
  })

  it("do not sum who is in the room, nor flag an answer that someone stopped", async () => {
    const turn = metric("turn", 0, { stopped: 1, http_500: 1 })
    const metrics = [metric("gauge", 554), metric("sync", 31), turn]
    await stage({
      at: "?view=metrics",
      answers: { "GET /metrics": { metrics } },
    })
    expect(screen.queryByText("554")).toBeNull()
    expect(screen.getByText("31")).toBeTruthy()
    const isBad = (name: string) =>
      screen.getByText(name).className.includes("warning")
    expect([isBad("stopped"), isBad("http_500")]).toEqual([false, true])
  })
})

it("a connection that dropped does not pass for an empty frame of the room", async () => {
  const lost = frameAt(1, {
    ...{ way: "received", type: "ws:lost", bytes: 0, wire: 0 },
    about: "the connection dropped without a close",
  })
  const body = { content: { is: "text", text: "" }, bytes: 0, isWhole: true }
  await stage({
    at: "?view=frames&open=1",
    answers: {
      "GET /frames": { rows: [lost], hasMore: false },
      "GET /frames/1": { ...lost, body },
    },
  })
  const row = screen.getByRole("option").textContent
  expect(row).toContain("the connection dropped without a close")
  expect(row).not.toMatch(/from room to tab|0 B/)
  expect(await screen.findByText("Tab")).toBeTruthy()
  for (const label of ["Direction", "Size"])
    expect(screen.queryByText(label, { selector: "dt" })).toBeNull()
  expect(screen.queryByText("Content")).toBeNull()
})

describe("the URL", () => {
  it("reopens the room, the tab and the filters", async () => {
    await stage({ at: "?room=room&view=frames&q=no+such+thing" })
    expect(
      screen.getByRole("tab", { name: "Frames" }).getAttribute("aria-selected"),
    ).toBe("true")
    expect(
      (screen.getByLabelText("Search the frames") as HTMLInputElement).value,
    ).toBe("no such thing")
    expect(screen.getByText("Nothing passes these filters")).toBeTruthy()
  })

  it("still has what was typed right before leaving when someone comes back", async () => {
    await stage()
    const field = () =>
      screen.getByLabelText<HTMLInputElement>("Search the frames")
    fireEvent.input(field(), { target: { value: "roadmap" } })
    await press(/^room/)
    await act(async () => window.history.back())
    await waitFor(() => expect(field().value).toBe("roadmap"))
  })

  it("follows each click, and the back button undoes it", async () => {
    await stage()
    await press(/^room/)
    expect(window.location.search).toBe("?room=room&view=frames")
    await act(async () => window.history.back())
    await waitFor(() => expect(window.location.search).toBe(""))
    await screen.findByRole("heading", { name: "Frames of every room" })
  })
})

describe("the screen with nothing to show", () => {
  it("teaches how to open the first room when there are no rooms and no frames", async () => {
    await stage({
      answers: {
        "GET /rooms": { rooms: [], hasMore: false },
        "GET /frames": { rows: [], hasMore: false },
      },
    })
    expect(
      screen.getByText(/devTicket\("http:\/\/127.0.0.1:8790"\)/),
    ).toBeTruthy()
  })

  it("warns when the connection is lost, and keeps what it had", async () => {
    const { wires } = await stage({
      answers: { "GET /frames": { rows: framesUpTo(3), hasMore: false } },
    })
    await act(async () => wires.last().close())
    expect(screen.getByRole("alert").textContent).toContain("does not answer")
    expect(screen.getByText("frame 3")).toBeTruthy()
  })

  it("says why a read was refused instead of waiting forever", async () => {
    await stage({ answers: { "GET /frames": undefined } })
    expect(screen.getByText("This cannot be seen from here")).toBeTruthy()
    expect(button("Try again")).toBeTruthy()
  })
})

describe("the keyboard", () => {
  it("goes to the search of the list on a slash, which is only a slash in a text field", async () => {
    await stage()
    const search = screen.getByLabelText("Search the frames")
    fireEvent.keyDown(document.body, { key: "/" })
    expect(document.activeElement).toBe(search)
    const wasFree = fireEvent.keyDown(search, { key: "/" })
    expect(wasFree).toBe(true)
  })

  it("enters the list of rooms on the down arrow, and leaves the up arrow to the search field", async () => {
    await stage()
    const search = screen.getByLabelText("Search the rooms")
    search.focus()
    const wasFree = fireEvent.keyDown(search, { key: "ArrowUp" })
    expect([wasFree, document.activeElement]).toEqual([true, search])
    await act(async () => void fireEvent.keyDown(search, { key: "ArrowDown" }))
    expect(document.activeElement).toBe(button(/^room/))
    expect(window.location.search).toContain("room=room")
  })

  it("moves through the rooms with the arrows", async () => {
    await stage()
    button(/^room/).focus()
    await act(
      async () => void fireEvent.keyDown(button(/^room/), { key: "ArrowDown" }),
    )
    expect(window.location.search).toContain("room=empty")
  })
})
