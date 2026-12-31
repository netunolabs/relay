import { describe, expect, it } from "vitest"

import { moved, type Place, placeOf, searchOf } from "../src/state/address.ts"
import { viewsIn } from "../src/state/views.ts"

const start = placeOf("")
const full: Place = {
  ...{ room: "doc:roadmap 2027/&?", view: "frames", q: "café & bye" },
  ...{ types: ["doc:edit", "refused"], person: "user:ana", line: "c1" },
  ...{ way: "sent", level: "error", open: 42, block: "conversation:chat" },
  ...{ shelf: "archive", sql: 'SELECT * FROM "log" WHERE a = 1', chaos: true },
  aim: "c1",
}

describe("the URL", () => {
  it("opens on the frames of every room, with nothing in the query", () => {
    expect(start).toMatchObject({ room: null, view: "frames", chaos: false })
    expect(searchOf(start)).toBe("")
  })

  it("carries the whole screen, accents included, and brings it back the same", () => {
    expect(placeOf(searchOf(full))).toEqual(full)
  })

  it.each([
    ["?view=logs&room=my-room", { view: "people" }],
    ["?view=people", { view: "frames" }],
    ["?view=<script>", { view: "frames" }],
    ["?open=abc", { open: null }],
    ["?open=-3", { open: null }],
    ["?way=sideways", { way: null }],
    ["?type=,,here", { types: ["here"] }],
  ])("does not break with %s", (search, expected) => {
    expect(placeOf(search)).toMatchObject(expected)
  })

  it("in another room, drops the filters and the open row of the list before", () => {
    const to = moved(full, { room: "other" })
    expect(to).toEqual({ ...start, room: "other", view: "frames", chaos: true })
  })

  it("in another view of the same room, keeps the aim of the faults", () => {
    const calls = moved(full, { view: "calls" })
    expect(calls).toMatchObject({ aim: "c1", line: null })
    expect(moved(full, { room: null }).aim).toBeNull()
  })

  it("keeps the aim on a single tab when a room opens", () => {
    expect(moved({ ...full, room: null }, { room: "my-room" }).aim).toBe("c1")
    expect(moved(full, { room: "other" }).aim).toBeNull()
  })

  it("drops a view that only a room has when the room closes", () => {
    const people = { ...full, view: "people" as const }
    expect(moved(people, { room: null }).view).toBe("frames")
  })
})

describe("the views of a source", () => {
  it("leave out what the cloud does not have", () => {
    const panels = ["rooms", "logs", "metrics", "content"] as const
    expect(viewsIn(["frames", "calls", "logs", "metrics"], panels)).toEqual([
      "logs",
      "metrics",
    ])
    expect(viewsIn(["people", "content", "sql"], panels)).toEqual(["content"])
  })
})
