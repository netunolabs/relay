// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"
import type { Person } from "../src/index.ts"
import { PeopleStack } from "../src/react/index.ts"

afterEach(cleanup)

const person = (name: string): Person => ({
  id: `user:${name}`,
  name,
  isMe: false,
  connections: [],
})
const names = ["Ana Maria Braga", "bruno", "Élcio Nunes", "😀 Face", "Eva"]
const people = names.map(person)

test("a named list, one person per item, accents kept in the initials, and the rest in a number", () => {
  const { getByRole, getAllByRole } = render(
    <PeopleStack people={people} label="Who is here" max={3} />,
  )
  const list = getByRole("list", { name: "Who is here" })
  expect(list.dataset.relay).toBe("people")
  const items = getAllByRole("listitem")
  expect(items.map((li) => li.textContent)).toEqual(["AB", "B", "ÉN", "+2"])
  expect(items.map((li) => li.title)).toEqual([...names.slice(0, 3), ""])
  expect(items.at(-1)?.dataset.relay).toBe("more")
})

test("with nobody left out there is no number, an emoji is one initial, and the app renders what it wants", () => {
  const all = render(<PeopleStack people={people} label="x" max={5} />)
  expect(all.getAllByRole("listitem").at(-2)?.textContent).toBe("😀F")
  expect(all.container.textContent).not.toContain("+")
  cleanup()
  const { container } = render(
    <PeopleStack
      people={people}
      label="x"
      className="row"
      renderPerson={(p) => <b>{p.name}</b>}
      renderMore={(n) => <i>more {n}</i>}
    />,
  )
  expect(container.querySelectorAll(".row b")).toHaveLength(4)
  expect(container.querySelector("i")?.textContent).toBe("more 1")
})
