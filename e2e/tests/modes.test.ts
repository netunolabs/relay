import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:net"
import { afterEach, describe, test } from "node:test"
import { MODES, type Mode } from "@netunolabs/relay/config"
import type { Relay } from "@netunolabs/relay-server"
import { archived } from "../src/archived.ts"
import type { Backstage } from "../src/backstage.ts"
import { modeNow, modesNow } from "../src/mode.ts"
import { perform, verdict, worstOf } from "../src/perform.ts"
import { freeFrom } from "../src/ports.ts"
import { said, stopped } from "../src/scenarios/as-room.ts"
import { onBlocks, overRoute } from "../src/scenarios/only.ts"
import type { Rig } from "../src/scenarios/rig.ts"
import { scenarios } from "../src/scenarios.ts"
import { assertUp, portsOf } from "../src/stack.ts"

describe("the mode", () => {
  const { MODE: before } = process.env
  afterEach(() => {
    if (before === undefined) delete process.env.MODE
    else process.env.MODE = before
  })

  test("comes from the environment, and defaults to the API", () => {
    delete process.env.MODE
    assert.equal(modeNow(), "api")
    process.env.MODE = "embedded"
    assert.equal(modeNow(), "embedded")
    process.env.MODE = "embeded"
    assert.throws(() => modeNow(), /MODE is one of none, embedded, api/)
  })

  test("the scenarios run in all three, or only in the one asked for", () => {
    delete process.env.MODE
    assert.deepEqual(modesNow(), MODES)
    process.env.MODE = "none"
    assert.deepEqual(modesNow(), ["none"])
    process.env.MODE = "nothing"
    assert.throws(() => modesNow(), /not "nothing"/)
  })
})

describe("a relay that started", () => {
  const live = { version: "v1", flaw: null }
  const handler = "http://127.0.0.1:1/internal/relay"

  test("in the mode asked for and with no flaw, is fine", () => {
    for (const mode of MODES) assertUp({ ...live, mode }, mode, handler)
    const waiting = { ...live, mode: "api", flaw: "CALLBACK_URL" } as const
    assertUp(waiting, "api", "")
  })

  test("in another mode, or with a variable that did not arrive, is refused", () => {
    const wrong = () => assertUp({ ...live, mode: "embedded" }, "api", handler)
    assert.throws(wrong, /in embedded mode, not api/)
    const lost = { ...live, mode: "api", flaw: "CALLBACK_URL" } as const
    assert.throws(() => assertUp(lost, "api", handler), /reports CALLBACK_URL/)
    const deaf = { ...live, mode: "embedded", flaw: "CALLBACK_SECRET" } as const
    assert.throws(() => assertUp(deaf, "embedded", handler), /CALLBACK_SECRET/)
  })
})

test("a port in use, the inspector's too, moves the stack to the next ones", async () => {
  const base = await freeFrom(8_900)
  const [, , inspector] = portsOf(base)
  const busy = createServer().listen(inspector, "127.0.0.1")
  await once(busy, "listening")
  try {
    const next = await freeFrom(base)
    assert.ok(next > base)
    assert.ok(!portsOf(next).some((port) => portsOf(base).includes(port)))
  } finally {
    busy.close()
  }
})

describe("a step that the mode does not have", () => {
  const play = async (mode: Mode) => {
    const [ran, lines]: [string[], string[]] = [[], []]
    const work = (name: string) => async () => void ran.push(name)
    const outcomes = await perform(
      [
        [
          "room",
          async (step) => {
            await step("presence", work("presence"))
            await step("doc", onBlocks({ mode }, work("doc")))
            await step("route", overRoute({ mode }, work("route")))
          },
        ],
      ],
      () => {},
    )
    const exit = verdict(outcomes, (line) => lines.push(line))
    const skipped = outcomes.filter(({ how }) => how === "skipped")
    return { ran, lines, exit, why: skipped.map(({ note }) => String(note)) }
  }

  test("does not run, says why, and counts without failing", async () => {
    const none = await play("none")
    assert.deepEqual([none.ran, none.exit], [["presence"], 0])
    assert.deepEqual(none.lines, ["1 passed, 2 skipped"])
    assert.match(none.why[0] ?? "", /has no docs and no conversations/)
    const embedded = await play("embedded")
    assert.deepEqual(embedded.ran, ["presence", "doc"])
    assert.match(embedded.why.join(), /the relay keeps the room/)
  })

  test("in `api`, everything runs", async () => {
    const { ran, lines } = await play("api")
    assert.deepEqual(ran, ["presence", "doc", "route"])
    assert.deepEqual(lines, ["3 passed"])
  })

  test("a run that failed weighs more than one that did not prove everything", () => {
    assert.equal(worstOf([0, 2, 1]), 1)
    assert.equal(worstOf([0, 2]), 2)
    assert.equal(worstOf([0, 0]), 0)
  })
})

describe("the scenarios of each mode", () => {
  const rig = { isLive: false } as Rig
  const faults = { clear: async () => {} }
  const chosen = (mode: Mode, names: string[] = []) =>
    scenarios({ mode, faults } as unknown as Backstage, names, rig)
  const namesIn = (mode: Mode) => chosen(mode).map(([name]) => name)

  test("`api` and `embedded` run the same ones for docs and conversations", () => {
    const same = ["contract", "door", "room", "doc", "conversation", "queue"]
    const all = [...same, "story", "crowded"]
    assert.deepEqual(namesIn("api"), [...all, "crash"])
    assert.deepEqual(namesIn("embedded"), [...all, "apart", "crash"])
  })

  test("with nobody to keep the rooms, they become a check of the refusal", () => {
    assert.deepEqual(namesIn("none"), ["door", "room", "disabled", "apart"])
  })

  test("a scenario asked by name in the wrong mode is skipped whole", async () => {
    const outcomes = await perform(chosen("none", ["doc"]), () => {})
    assert.deepEqual(
      outcomes.map(({ step, how }) => [step, how]),
      [["doc", "skipped"]],
    )
    assert.throws(() => chosen("none", ["dox"]), /no such scenario: dox/)
  })

  test("with a live relay, what measures the delivery to the API only runs in `api`", () => {
    const there = { isLive: true } as Rig
    const names = (mode: Mode) =>
      scenarios({ mode, faults } as unknown as Backstage, [], there).map(
        ([name]) => name,
      )
    const missing = names("api").filter((n) => !names("embedded").includes(n))
    assert.deepEqual(missing, ["agents", "outage"])
    assert.ok(!names("api").includes("crash"))
    const bare = ["sleep", "swap", "ghost", "thousand"]
    const here = ["door", "room", "disabled", "apart"]
    assert.deepEqual(names("none").sort(), [...bare, ...here].sort())
  })
})

describe("what the archive of a room says", () => {
  const rows = [said(1, "one"), said(2, "two"), stopped(3, "turn.1")]
  const asked: [string, unknown][] = []
  const inside = {
    ...{ last: 3, rows, snapshot: null, agents: [] },
    ...{ clients: [[7, "user:ana"]], gone: null as object | null },
  }
  const relay = {
    room: () => ({
      ask: async (action: string, payload: unknown) => {
        asked.push([action, payload])
        return action === "info"
          ? { blocks: { "conversation:chat": {} } }
          : inside
      },
    }),
  } as unknown as Relay
  const shelf = archived(relay)

  test("has the format of the API's database", async () => {
    const kept = await shelf.block("room", "conversation:chat")
    assert.deepEqual(asked.splice(0), [
      ["archive", { block: "conversation:chat" }],
    ])
    assert.deepEqual([...kept.rows.keys()], [1, 2, 3])
    assert.equal(kept.clients.get(7), "user:ana")
    const [total] = await shelf.totals("room")
    const want = { room: "room", block: "conversation:chat", last: 3, rows: 3 }
    assert.deepEqual(total, want)
  })

  test("the messages come in order, the last ones or those before one", async () => {
    const seqs = async (...ask: [before?: number, max?: number]) =>
      (await shelf.messages("room", "chat", ...ask)).map(({ seq }) => seq)
    assert.deepEqual(await seqs(), [1, 2, 3])
    assert.deepEqual(await seqs(3), [1, 2])
    assert.deepEqual(await seqs(3, 1), [2])
  })

  test("only a whole deleted room counts as deleted", async () => {
    assert.equal(await shelf.goneAt("room"), null)
    inside.gone = { outcome: "gone", at: 5 }
    assert.equal(await shelf.goneAt("room"), null)
    inside.gone = { outcome: "gone", at: 5, room: true }
    assert.equal(await shelf.goneAt("room"), 5)
  })
})
