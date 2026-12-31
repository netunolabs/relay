import { describe, expect, it } from "vitest"

import * as samples from "../../cli/src/inspect/examples.ts"
import type { LineRow, PersonRow, RoomRow } from "../src/api/protocol.ts"
import { attendeesOf } from "../src/room/attendees.ts"
import { blockName, blocksOf } from "../src/room/blocks.tsx"
import { shownOf } from "../src/room/cell.tsx"
import { firstLook } from "../src/room/sql.tsx"
import { roomsShown } from "../src/shell/rooms.ts"

const [ana, echo] = samples.people as [PersonRow, PersonRow]
const [tab] = samples.lines as [LineRow]
const [room] = samples.rooms as [RoomRow]

describe("who is in the room", () => {
  it("is the tabs that the door sees, before the room is asked", () => {
    expect(attendeesOf([tab], null)).toEqual([
      {
        ...{ id: "c1", name: "Ana", actor: "user:ana", by: null },
        ...{ level: "write", ticket: tab.ticket, line: tab, here: null },
      },
    ])
  })

  it("joins the tab with its presence, and also shows who has no tab", () => {
    const all = attendeesOf([tab], [ana, echo])
    expect(all.map(({ id, here }) => [id, here?.id])).toEqual([
      ["c1", "9f3e21aa"],
      ["77aa01bc", "77aa01bc"],
    ])
    expect(all[1]).toMatchObject({ by: "user:ana", line: null })
  })

  it("finds the presence by the connection, if the room did not say the tab", () => {
    const [who] = attendeesOf([tab], [{ ...ana, line: null }])
    expect(who?.here?.actor).toBe("user:ana")
  })

  it("leaves out a tab that dropped after the read", () => {
    const back = { ...tab, id: "c2", connection: null }
    const all = attendeesOf([back], [ana, echo])
    expect(all.map(({ id }) => id)).toEqual(["c2", "77aa01bc"])
  })

  it("keeps two tabs of the same person as two", () => {
    const other = { ...tab, id: "c2", connection: "other" }
    expect(attendeesOf([tab, other], [ana])).toHaveLength(2)
  })
})

describe("the blocks", () => {
  it("are the ones on disk while the room is not woken", () => {
    const [text] = blocksOf(room, null)
    expect(text).toEqual({ block: "doc", lines: 12, bytes: 840, info: null })
  })

  it("include what still exists only in memory", () => {
    const { blocks } = samples.info
    const shown = blocksOf({ blocks: [] }, blocks)
    expect(shown.map(({ block, lines }) => [block, lines])).toEqual([
      ["doc", null],
      ["conversation:chat", null],
    ])
  })

  it("have a name each", () => {
    expect([blockName("doc"), blockName("conversation:chat")]).toEqual([
      "Doc",
      "chat",
    ])
  })
})

describe("the first look at a table", () => {
  const column = (name: string, isKey = false) => ({ name, type: "", isKey })

  it("shows the last rows, if there is a single key", () => {
    const columns = [column("id", true), column("data")]
    expect(firstLook({ name: "log", rows: 3, columns })).toBe(
      'SELECT * FROM "log" ORDER BY "id" DESC LIMIT 100',
    )
  })

  it("makes up no order when the key has two columns, and quotes the name", () => {
    const columns = [column("a", true), column("b", true)]
    expect(firstLook({ name: 'a"b', rows: 0, columns })).toBe(
      'SELECT * FROM "a""b" LIMIT 100',
    )
  })
})

describe("the list of rooms", () => {
  const rooms = [
    { ...room, room: "zebra", connections: 1 },
    { ...room, room: "Beta", connections: 0 },
    { ...room, room: "alpha", connections: 0 },
  ]
  const names = (search: string) =>
    roomsShown(rooms, search).map(({ room }) => room)

  it("puts the ones with people first, and the rest by name", () => {
    expect(names("")).toEqual(["zebra", "alpha", "Beta"])
  })

  it("ignores case and surrounding spaces in a search", () => {
    expect(names(" BET ")).toEqual(["Beta"])
  })
})

describe("a blob", () => {
  const hexOf = (text: string) => Buffer.from(text).toString("hex")

  it("with a message shows as text, even when cut inside an accented character", () => {
    expect(shownOf(hexOf('{"text":"olá"}'))).toBe('{"text":"olá"}')
    expect(shownOf(hexOf("olá").slice(0, -2))).toBe("ol")
  })

  it("that is binary stays in hexadecimal, only the start", () => {
    for (const hex of ["01010ee2c49d0b", "ff00", ""])
      expect(shownOf(hex)).toBe(hex)
    expect(shownOf("00ff".repeat(200))).toBe("00ff".repeat(32))
  })
})
