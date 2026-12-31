// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode, StrictMode, useEffect } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { TicketSource } from "../src/index.ts"
import { useDoc, useDocField, useUnmergedText } from "../src/react/doc.ts"
import { RelayProvider, RelayRoom } from "../src/react/index.ts"
import { useDocSession } from "../src/react/use-doc-session.ts"
import { FakeRoom, FIELD, Wire } from "./doc-room.ts"
import { pass, setUp, tearDown, typing, until } from "./doc-tab.ts"

let room: FakeRoom
beforeEach(() => {
  setUp()
  room = new FakeRoom("wiki:acme:1")
})
afterEach(async () => {
  cleanup()
  await act(() => pass(300))
  await tearDown()
})

const ticket = vi.fn<TicketSource>(async ({ room }) => ({
  ticket: "user:ana|write|react",
  url: "wss://relay.test",
  room,
  level: "write",
}))

function wrapper({ children }: { children: ReactNode }) {
  const inside = createElement(RelayRoom, {
    ...{ id: room.name, editorVersion: 1, children },
  })
  const provider = createElement(RelayProvider, {
    ...{ person: "user:ana", ticket, graceMs: 100, children: inside },
  })
  return createElement(StrictMode, null, provider)
}

const settle = (check: () => unknown, what: string) =>
  act(() => until(check, what))

/** What the editor extension does: it opens the field while it is on the screen. */
function useEditorIn(field: string) {
  const { it } = useDocSession()
  useEffect(() => it.openField(field), [it, field])
  return useDocField(field)
}

test("useDoc opens only once in strict mode, and closes when it leaves the screen", async () => {
  let drawn = 0
  const { result, unmount } = renderHook(
    () => {
      drawn++
      return { ...useDoc(), field: useEditorIn(FIELD) }
    },
    { wrapper },
  )
  expect(result.current.doc).toBeNull()
  expect(result.current.field.isReady).toBe(false)
  await settle(() => result.current.field.isEditable, "enter")
  expect(result.current.status.phase).toBe("live")
  expect(Wire.all).toHaveLength(1)
  expect(result.current.field.isReady).toBe(true)

  const { doc, provider } = result.current
  if (!doc || !provider) throw new Error("no doc")
  act(() => doc.transact(() => typing("from the screen")(doc)))
  expect(result.current.save).toBe("saving")
  await settle(() => result.current.save === "saved", "save")
  expect(room.text).toBe("from the screen")
  expect(result.current.doc).toBe(doc)

  const before = drawn
  provider.awareness(FIELD).setLocalStateField("cursor", null)
  room.edit(typing(" and another"))
  await act(() => pass(200))
  expect(drawn).toBe(before)

  unmount()
  await act(() => pass(300))
  expect(room.lines.size).toBe(0)
})

test("useUnmergedText brings the unmerged texts and discards them", async () => {
  room.refuse = () => "full"
  const { result } = renderHook(
    () => ({ ...useDoc(), ...useUnmergedText(), field: useEditorIn(FIELD) }),
    { wrapper },
  )
  await settle(() => result.current.field.isEditable, "enter")
  const { key, doc } = result.current
  if (!doc) throw new Error("no doc")
  act(() => doc.transact(() => typing("did not fit")(doc)))
  await settle(() => result.current.unmerged.length === 1, "offer")
  await settle(() => result.current.field.isEditable, "start over")
  expect(result.current.key).not.toBe(key)
  expect(result.current.unmerged[0]).toMatchObject({
    ...{ field: FIELD, text: "did not fit", why: "full" },
  })
  const { discard, unmerged } = result.current
  await act(() => {
    const done = discard(unmerged[0]?.id ?? "")
    return Promise.all([done, pass(50)])
  })
  expect(result.current.unmerged).toEqual([])
})

test("useUnmergedText with one field brings only its own", async () => {
  const { result } = renderHook(
    () => ({
      doc: useDoc().doc,
      body: useUnmergedText(FIELD).unmerged,
      title: useUnmergedText("title").unmerged,
      loose: useUnmergedText(null).unmerged,
      fields: [useEditorIn(FIELD), useEditorIn("title")],
    }),
    { wrapper },
  )
  const areOpen = () => result.current.fields.every((f) => f.isEditable)
  await settle(areOpen, "enter")
  const { doc } = result.current
  if (!doc) throw new Error("no doc")
  room.refuse = () => "full"
  act(() => doc.transact(() => typing("from the title", "title")(doc)))
  await settle(() => result.current.title.length === 1, "offer")
  expect(result.current.title[0]?.text).toBe("from the title")
  expect(result.current.body).toEqual([])
  expect(result.current.loose).toEqual([])
})

test("two places on the screen share the same doc", async () => {
  const { result } = renderHook(
    () => ({ all: [useDoc(), useDoc()], field: useEditorIn(FIELD) }),
    { wrapper },
  )
  await settle(() => result.current.field.isEditable, "enter")
  const [one, two] = result.current.all
  expect(one?.doc).toBe(two?.doc)
  expect(Wire.all).toHaveLength(1)
  expect(Wire.all[0]?.openings).toHaveLength(1)
})

test("typing in one field does not re-render whoever shows only the other", async () => {
  let drawn = 0
  const { result } = renderHook(
    () => {
      drawn++
      const { it } = useDocSession()
      return { it, title: useEditorIn("title"), body: useEditorIn(FIELD) }
    },
    { wrapper },
  )
  const { current } = result
  await settle(
    () => result.current.title.isEditable && result.current.body.isEditable,
    "enter",
  )
  const before = drawn
  const { doc } = current.it.get()
  if (!doc) throw new Error("no doc")
  await act(async () => {
    doc.transact(() => typing("in the body")(doc))
    await pass(300)
  })
  expect(room.text).toBe("in the body")
  expect(drawn).toBe(before)
})

test("with a selector, whoever wants only the document does not re-render when its content changes", async () => {
  let drawn = 0
  const { result } = renderHook(
    () => {
      drawn++
      return { field: useEditorIn(FIELD), doc: useDoc((view) => view.doc) }
    },
    { wrapper },
  )
  expect(result.current.doc).toBeNull()
  await settle(() => result.current.field.isEditable, "enter")
  const { doc } = result.current
  if (!doc) throw new Error("no doc")
  const before = drawn
  await act(async () => {
    doc.transact(() => typing("from the screen")(doc))
    await pass(300)
  })
  expect(room.text).toBe("from the screen")
  expect([drawn, result.current.doc]).toEqual([before, doc])
})

test("a field with no editor here, that another person fills in, shows up ready", async () => {
  const { result } = renderHook(
    () => ({ body: useEditorIn(FIELD), title: useDocField("title") }),
    { wrapper },
  )
  await settle(() => result.current.body.isEditable, "enter")
  expect(result.current.title.isReady).toBe(false)
  await act(async () => {
    room.edit(typing("hi", "title"), "user:bruno", "title")
    await pass(50)
  })
  expect(result.current.title).toEqual({
    ...{ isReady: true, isEditable: true, isRefused: false },
  })
})
