import assert from "node:assert/strict"
import { describe, type TestContext, test } from "node:test"
import type { Room } from "@netunolabs/relay-client"
import { Echo, judge, measured } from "../src/measure.ts"
import { type Outcome, perform, verdict } from "../src/perform.ts"

const full = { isFull: true }
const beside = (edge: number, ...all: number[]) => ({ all, edge: [edge] })
const FINE = beside(20, 40, 50, 60)
const BAD = beside(90, 40, 50, 260)
const character = (...all: number[]) => ({
  measures: [{ what: "character", all, most: 250 }],
})

/**
 * Two screens on a network that takes this long, on a clock that only the network moves. There is
 * no edge: a request to it is lost.
 */
function echoAt(t: TestContext, ms: number) {
  let now = 0
  t.mock.method(performance, "now", () => now)
  const heard = new Set<(event: unknown) => void>()
  const from = {
    broadcast: (event: unknown) => {
      now += ms
      for (const tell of heard) tell(event)
    },
  }
  return new Echo(
    from as unknown as Room,
    { onEvent: heard } as unknown as Room,
    "http://127.0.0.1:1",
  )
}

describe("what a run proves", () => {
  test("within the limit it passes, and keeps the numbers", () => {
    const { how, note, numbers } = judge(character(100, 200), {
      ...full,
      network: FINE,
    })
    assert.equal(how, "ok")
    const near = "plain network 50 and 60, to the edge only 20 and 20"
    assert.equal(note, `p50 and p95: character 100 and 200 of 250, ${near}`)
    assert.deepEqual(numbers.character, {
      ...{ n: 2, p50: 100, p95: 200, max: 200, most: 250 },
    })
  })

  test("over the limit it fails, and without the limits it only shows", () => {
    const late = character(100, 300)
    assert.equal(judge(late, { ...full, network: FINE }).how, "failed")
    assert.equal(judge(late, { isFull: false, network: BAD }).how, "ok")
  })

  test("on a bad network it is void, within the limit or over it", () => {
    for (const round of [character(100), character(300)])
      assert.equal(judge(round, { ...full, network: BAD }).how, "void")
  })

  test("over the limit because of the network it is void, because of the relay it fails", () => {
    const network = beside(70, 192)
    const howIs = (ms: number) => judge(character(ms), { ...full, network }).how
    assert.deepEqual([250, 260, 292, 293].map(howIs), [
      ...["ok", "void", "void", "failed"],
    ])
    assert.equal(judge(character(260), full).how, "failed")
  })

  test("a slow room is not taken for a bad network, nor the other way round", () => {
    const howIn = (network: ReturnType<typeof beside>) =>
      judge(character(430), { ...full, network }).how
    assert.equal(howIn(beside(20, 430)), "failed")
    assert.equal(howIn(beside(240, 430)), "void")
    assert.equal(howIn(beside(20, 130, 140, 430)), "void")
  })

  test("without a single measure it does not pass", () => {
    assert.throws(() => judge(character(), full), /nobody measured: character/)
  })
})

describe("the plain network next to it", () => {
  const broken = (echo: Echo) =>
    measured(full, echo, async () => {
      await echo.once()
      throw new Error("someone dropped")
    })

  test("a failure on a bad network does not count", async (t) => {
    const { how, numbers } = await broken(echoAt(t, 230))
    assert.deepEqual([how, numbers.error], ["void", "someone dropped"])
  })

  test("on a good network it counts", async (t) => {
    await assert.rejects(broken(echoAt(t, 1)), /someone dropped/)
  })
})

describe("a void run is repeated", () => {
  const run = async (...networks: (typeof FINE)[]) => {
    let round = 0
    const saved: number[] = []
    const outcomes = await perform(
      [
        [
          "pace",
          async (step) => {
            await step("the character", async () => {
              const network = networks[round++] ?? FINE
              return judge(character(100), { ...full, network })
            })
            await step("the next one", async () => {})
          },
        ],
      ],
      () => {},
      { restMs: 1, save: (all) => saved.push(all.length) },
    )
    const said: string[] = []
    const code = verdict(outcomes, (line) => said.push(line))
    const hows = outcomes.map(({ how }: Outcome) => how)
    return { hows, code, said, saved }
  }

  test("until the network is better", async () => {
    const { hows, code, saved } = await run(BAD, FINE)
    assert.deepEqual([hows, code], [["void", "ok", "ok"], 0])
    assert.deepEqual(saved, [1, 2, 3])
  })

  test("or three times, and then it neither passes nor fails", async () => {
    const { hows, code, said } = await run(BAD, BAD, BAD)
    assert.deepEqual([hows, code], [["void", "void", "void", "ok"], 2])
    const lost = "void, because of the network: pace, the character"
    assert.deepEqual(said, ["1 passed", lost])
  })
})
