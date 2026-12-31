import { type ChildProcess, spawn } from "node:child_process"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { infoOf, type Rig, within } from "./rig.ts"
import { newRoom, othersIn, Tab } from "./tab.ts"

const GHOST = join(import.meta.dirname, "../ghost.ts")
const MINUTE = 60_000
const GONE_MS = 4 * MINUTE
const LINGER_MS = 2 * MINUTE
/** Off the pace of the ping, 25 s, and of the sweep, 60 s: each one dies at another point of them. */
const APART_MS = 13_000

const seconds = (ms: number) => Math.round(ms / 1_000)

/** Whoever stays alive in the room, and what they see of the rest. */
export class Witness {
  readonly room = newRoom()
  private readonly backstage: Backstage
  private readonly tab: Tab
  private readonly left = new Map<string, number>()
  private here = new Set<string>()

  constructor(backstage: Backstage) {
    this.backstage = backstage
    this.tab = new Tab(backstage, "ana")
  }

  async enter() {
    const view = await this.tab.join(this.room)
    view.subscribe(() => {
      const now = new Set(othersIn(view).map(({ name }) => name))
      for (const name of this.here)
        if (!now.has(name)) this.left.set(name, Date.now())
      this.here = now
    })
  }

  sees = (name: string) => this.here.has(name)

  /** Waits for these people to disappear. Says how long each one stayed on the screen, in seconds. */
  async miss(died: Map<string, number>) {
    const isGone = () => ![...died.keys()].some(this.sees)
    await until(isGone, "all of them gone", { ms: GONE_MS + 2 * MINUTE })
    same(this.tab.drops(this.room), [], "the drops of whoever is alive")
    const stayed = [...died].map(([name, at]) =>
      seconds((this.left.get(name) ?? Infinity) - at),
    )
    const [worst, note] = [Math.max(...stayed), stayed.join(", ")]
    expect(Math.min(...stayed) >= 0, `someone left before they died: ${note}`)
    return within(
      "on the screen after their death, in s",
      worst,
      seconds(GONE_MS),
      note,
    )
  }

  /** For how long the room still counts the connections it has closed. */
  async lingering() {
    const began = Date.now()
    for (; ; await sleep(15_000)) {
      const { lingering, connections } = await infoOf(this.backstage, this.room)
      const took = `${seconds(Date.now() - began)} s`
      same(connections, 1, "the open connections")
      if (!lingering) return `the room counts none of them after ${took}`
      if (Date.now() - began > LINGER_MS)
        return `the room still counts ${lingering} after ${took}`
    }
  }

  leave() {
    this.tab.leave()
  }
}

/** Processes of this machine, frozen midway: the connection stays open, and silent. */
async function frozen(
  backstage: Backstage,
  step: Step,
  witness: Witness,
  isFull: boolean,
) {
  const names = Array.from({ length: 5 }, (_, i) => `frozen-${i + 1}`)
  const children = new Map<string, ChildProcess>()
  // A frozen process does not hear any other signal, and would be left behind.
  const killAll = () => {
    for (const child of children.values()) child.kill("SIGKILL")
  }
  process.once("exit", killAll)
  const haunt = async (name: string) => {
    const session = await backstage.access.signIn(`user:${name}`, name)
    const child = spawn(process.execPath, [GHOST], {
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        API_URL: backstage.url,
        GHOST_ROOM: witness.room,
        GHOST_NAME: name,
        GHOST_SESSION: session,
        GHOST_UNTIL: String(Date.now() + 60 * MINUTE),
      },
    })
    children.set(name, child)
  }
  const died = new Map<string, number>()
  try {
    await step("five processes freeze, one at a time", async () => {
      await Promise.all(names.map(haunt))
      const isIn = () => names.every(witness.sees)
      await until(isIn, "all five inside", { ms: 30_000 })
      for (const [name, child] of children) {
        expect(witness.sees(name), `${name} left too early`)
        child.kill("SIGSTOP")
        died.set(name, Date.now())
        await sleep(isFull ? APART_MS : 200)
      }
      if (isFull) return
      await sleep(3_000)
      expect(names.every(witness.sees), "someone disappeared without a close")
      return "they take minutes to disappear: only with FULL=1"
    })
    if (isFull) {
      await step("the frozen ones disappear, and nobody alive drops", () =>
        witness.miss(died),
      )
      await step("the room may still count the dead connections", () =>
        witness.lingering(),
      )
    }
    await step("once they are dead, the room forgets them", async () => {
      killAll()
      const forgot = async () => {
        const now = await infoOf(backstage, witness.room)
        return now.connections === 1 && !now.lingering
      }
      await until(forgot, "the room forgetting", { ms: MINUTE, every: 500 })
      const isAlone = () => !names.some(witness.sees)
      await until(isAlone, "all of them off the screen")
    })
  } finally {
    killAll()
    process.off("exit", killAll)
  }
}

/** Connections that die without a word, with someone alive in the same room. */
export async function ghost(backstage: Backstage, step: Step, { isFull }: Rig) {
  const witness = new Witness(backstage)
  try {
    await witness.enter()
    await frozen(backstage, step, witness, isFull)
  } finally {
    witness.leave()
  }
}
