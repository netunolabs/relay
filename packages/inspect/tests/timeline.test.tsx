import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { ROW_PX } from "../src/timeline/window.ts"
import {
  frameAt,
  framesUpTo,
  passes,
  resizeTo,
  stage,
  stopTimers,
} from "./stage.tsx"

const list = () => screen.getByRole("listbox", { name: "Frames" })
const rows = () => screen.getAllByRole("option")
const has = (n: number) => screen.queryByText(`frame ${n}`) !== null

function box() {
  const it = list().parentElement
  if (!it) throw new Error("the list is inside a box that scrolls")
  return it
}

const scrollTo = (top: number) =>
  act(async () => {
    box().scrollTop = top
    fireEvent.scroll(box())
  })

const press = (key: string) =>
  act(async () => void fireEvent.keyDown(list(), { key }))

/** The URL follows right behind the screen. */
const goesTo = (search: string) =>
  waitFor(() => expect(window.location.search).toBe(search))

const withFrames = (last: number, at = "") =>
  stage({
    at,
    answers: { "GET /frames": { rows: framesUpTo(last), hasMore: false } },
  })

describe("a live list", () => {
  it("has 5,000 rows, and renders only the visible ones", async () => {
    await withFrames(5_000)
    expect(rows().length).toBeLessThan(60)
    expect(rows()[0]?.getAttribute("aria-setsize")).toBe("5000")
    expect(has(5_000)).toBe(true)
  })

  it("follows the end while nobody scrolls", async () => {
    const { hear } = await withFrames(200)
    await hear({ t: "frames", rows: framesUpTo(300, 201) })
    expect(has(300)).toBe(true)
  })

  it("does not pull someone who scrolled up, and shows how to go back to the end", async () => {
    const { hear } = await withFrames(1_000)
    await scrollTo(ROW_PX * 400)
    await hear({ t: "frames", rows: framesUpTo(1_100, 1_001) })
    expect(box().scrollTop).toBe(ROW_PX * 400)
    expect(has(401)).toBe(true)
    await act(
      async () =>
        void fireEvent.click(
          screen.getByRole("button", { name: "Go to the end" }),
        ),
    )
    expect(has(1_100)).toBe(true)
    expect(screen.queryByRole("button", { name: "Go to the end" })).toBeNull()
  })

  it("keeps the row in place when the oldest ones leave at the limit", async () => {
    const { hear } = await withFrames(5_000)
    await scrollTo(ROW_PX * 2_000)
    await hear({ t: "frames", rows: framesUpTo(5_100, 5_001) })
    expect(box().scrollTop).toBe(ROW_PX * 1_900)
    expect(has(2_001)).toBe(true)
  })
})

describe("the pause", () => {
  const toggle = (name: RegExp) =>
    act(async () => void fireEvent.click(screen.getByRole("button", { name })))

  it("holds the list, counts what passes the filter, and shows it all on resume", async () => {
    const { hear } = await withFrames(10, "?q=frame")
    await toggle(/^Pause/)
    await hear({
      t: "frames",
      rows: [frameAt(11), frameAt(12, { about: "other" }), frameAt(13)],
    })
    expect(has(13)).toBe(false)
    await toggle(/^Resume, 2 waiting/)
    expect(has(13)).toBe(true)
  })

  it("ends for good with another start, even when it goes past the number from before", async () => {
    const { said, hear, restart } = await withFrames(5)
    await toggle(/^Pause/)
    said["GET /frames"] = { rows: [], hasMore: false }
    await restart()
    const rows = framesUpTo(9).map((row) => ({
      ...row,
      about: `new ${row.n}`,
    }))
    await hear({ t: "frames", rows })
    expect(screen.getByText("new 9")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy()
  })
})

describe("an open row", () => {
  const detail = {
    ...frameAt(8),
    body: {
      bytes: 10,
      isWhole: true,
      content: { is: "json", value: { a: 1 } },
    },
  }

  it("opens with the arrows, shows its content, and closes with Esc", async () => {
    await stage({
      answers: {
        "GET /frames": { rows: framesUpTo(9), hasMore: false },
        "GET /frames/9": { ...detail, ...frameAt(9) },
        "GET /frames/8": detail,
      },
    })
    await press("ArrowUp")
    await goesTo("?open=9")
    await press("ArrowUp")
    await goesTo("?open=8")
    const aside = screen.getByRole("complementary", {
      name: "Details",
    })
    expect(aside.textContent).toContain('"a"')
    await press("Escape")
    await goesTo("")
  })

  it("does not wait for the URL, which the browser stops changing", async () => {
    await withFrames(50)
    const replace = vi.spyOn(window.history, "replaceState")
    replace.mockImplementation(() => {})
    stopTimers()
    for (let i = 0; i < 20; i++) await press("ArrowUp")
    const chosen = screen.getByRole("option", { selected: true })
    expect(chosen.textContent).toContain("frame 31")
    expect(replace).not.toHaveBeenCalled()
    await passes(100)
    expect(replace).toHaveBeenCalledOnce()
  })

  it("gives the focus back to the list when its detail closes", async () => {
    await withFrames(9, "?open=9")
    const close = screen.getByRole("button", { name: "Close" })
    close.focus()
    await act(async () => close.click())
    expect(document.activeElement).toBe(list())
  })

  it("closes with another start: its number belongs to another frame", async () => {
    const { restart } = await withFrames(9, "?open=9&line=c1")
    await restart()
    expect(screen.queryByRole("complementary")).toBeNull()
    await goesTo("")
  })

  it("shows in the middle of the list when a link leads to it", async () => {
    await withFrames(3_000, "?open=1500")
    expect(has(1_500)).toBe(true)
    expect(has(3_000)).toBe(false)
  })

  it("stays visible when the detail shrinks the list", async () => {
    await withFrames(1_000)
    await press("ArrowUp")
    await resizeTo(228)
    expect(box().scrollTop).toBe(ROW_PX * 1_000 - 200)
    await scrollTo(ROW_PX * 300)
    await resizeTo(128)
    expect(box().scrollTop).toBe(ROW_PX * 300)
  })

  it("does not move with what arrives", async () => {
    const { hear } = await withFrames(1_000)
    await press("ArrowUp")
    const { scrollTop } = box()
    await hear({ t: "frames", rows: framesUpTo(1_200, 1_001) })
    expect(box().scrollTop).toBe(scrollTop)
    expect(has(1_000)).toBe(true)
  })
})
