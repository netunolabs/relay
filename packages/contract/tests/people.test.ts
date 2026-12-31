import { describe, expect, test } from "vitest"
import { type Here, peopleOf, presentOf } from "../src/index.ts"

const here = (id: string, change: Partial<Here> = {}): Here => ({
  ...{ id, actor: "user:ana", name: "Ana", level: "write" },
  ...{ state: null, kit: null, ...change },
})
const nina = { actor: "agent:nina", name: "Nina" }
const people = (...all: Here[]) => peopleOf(all.map(presentOf))

describe("who is in the room, by person", () => {
  test("two tabs are two connections of the same person, in order of arrival", () => {
    const kit = { cursor: { at: 1 }, typing: "chat" }
    const bia = { actor: "user:bia", name: "Bia" }
    const all = people(
      here("a1", { state: { page: 3 } }),
      here("b1", { ...bia, level: "read" }),
      here("a2", { kit }),
    )
    expect(all).toStrictEqual([
      {
        ...{ id: "user:ana", name: "Ana" },
        connections: [
          { id: "a1", level: "write", presence: { page: 3 }, typing: null },
          { id: "a2", level: "write", presence: {}, typing: "chat" },
        ],
      },
      {
        ...{ id: "user:bia", name: "Bia" },
        connections: [{ id: "b1", level: "read", presence: {}, typing: null }],
      },
    ])
    expect(people()).toEqual([])
  })

  test("someone who changes their name shows the one of the newest connection", () => {
    const names = (...all: Here[]) => people(...all).map((p) => p.name)
    const [old, renamed] = [here("a1"), here("a2", { name: "Ana Souza" })]
    const bia = here("b1", { actor: "user:bia", name: "Bia" })
    expect(names(old, bia, renamed)).toEqual(["Ana Souza", "Bia"])
    expect(names(old, bia)).toEqual(["Ana", "Bia"])
  })

  test("an agent that works for two people is one, and each connection says for whom", () => {
    const by = ["user:ana", "user:bia"].map((by, i) =>
      here(`g${i}`, { ...nina, by }),
    )
    const [agent, ...rest] = people(...by)
    expect(rest).toEqual([])
    expect(agent).toMatchObject({ id: "agent:nina", by: "user:bia" })
    expect(agent?.connections.map((c) => c.by)).toEqual([
      ...["user:ana", "user:bia"],
    ])
  })

  test("what is not an object does not reach the screen, and neither does a `kit` that makes no sense", () => {
    const [ana] = people(
      here("a1", { state: "loose", kit: "loose" }),
      here("a2", { state: ["list"], kit: { typing: "a bad name" } }),
    )
    const nothing = { level: "write", presence: {}, typing: null }
    expect(ana?.connections).toEqual([
      { id: "a1", ...nothing },
      { id: "a2", ...nothing },
    ])
  })
})
