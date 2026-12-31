import { setTimeout as sleep } from "node:timers/promises"
import type { Backstage } from "../backstage.ts"
import { expect, type Step } from "../steps.ts"
import { until } from "../watch.ts"
import { delivered, inApi } from "./doc.ts"
import type { Rig } from "./rig.ts"
import { newRoom, Tab } from "./tab.ts"
import { settled, Typist, typing } from "./typist.ts"

/** A process does not choose when it dies. */
const anyMoment = (ms: number) => sleep(Math.random() * ms)

/** The process of the rooms is killed while two people type: only what was on disk comes back. */
export async function crash(
  backstage: Backstage,
  step: Step,
  { isFull, crash: kill, deploy }: Rig,
) {
  if (!kill) throw new Error("only a relay on this machine can be killed")
  const times = isFull ? 10 : 3

  /** Two people in a new doc, each on their own line or not. They leave at the end. */
  const together = async <T>(
    isApart: boolean,
    work: (room: string, people: Typist[], tabs: Tab[]) => Promise<T>,
  ): Promise<T> => {
    const room = newRoom()
    const tabs = ["ana", "bia"].map((name) => new Tab(backstage, name))
    try {
      const sat = tabs.map((tab) => Typist.at(tab, room))
      const people = await Promise.all(sat)
      if (isApart) for (const one of people) one.sitApart()
      return await work(room, people, tabs)
    } finally {
      for (const tab of tabs) tab.leave()
    }
  }

  const outlive = (isApart: boolean) => () =>
    together(isApart, async (room, people) => {
      const stop = new AbortController()
      const { all, meanwhile } = typing(people, stop.signal)
      const both = (phase: "offline" | "live") =>
        Promise.all(people.map(({ doc }) => doc.is(phase, 30_000)))
      try {
        for (let i = 0; i < times; i++) {
          await meanwhile(anyMoment(4_000))
          await kill()
          await meanwhile(both("offline"))
          await meanwhile(deploy())
          await meanwhile(both("live"))
        }
      } finally {
        stop.abort()
      }
      await all
      const letters = await settled(backstage, room, people)
      return `${letters} characters, and ${times} crashes`
    })
  const what = "it dies and comes back, and no character is lost"
  await step(`${what}, each person on their own line`, outlive(true))
  // Here each character attaches to one of the other person, which may also have been lost.
  await step(`${what}, on the same line`, outlive(false))

  await step("what the screen said was saved is already on disk", async () => {
    let [typed, shown, kept] = [0, 0, 0]
    for (let i = 0; i < times; i++)
      await together(true, async (room, people, tabs) => {
        const stop = new AbortController()
        const { all, meanwhile } = typing(people, stop.signal, { rests: true })
        const seen = () => people.map(({ saved }) => saved)
        try {
          await meanwhile(anyMoment(4_000))
          const before = seen()
          const isSaid = () => seen().some((n, i) => n > (before[i] ?? 0))
          // It dies as soon as a screen says it saved: if the screen spoke too soon, it shows here.
          const saves = until(isSaid, "a screen saying that it saved", {
            ms: 20_000,
          })
          await meanwhile(saves)
          await kill()
        } finally {
          stop.abort()
        }
        const said = seen()
        // Whoever came back would send what is missing: here only the disk says what there was.
        for (const tab of tabs) tab.leave()
        await all
        await deploy()
        const carla = new Tab(backstage, "carla")
        tabs.push(carla)
        const { text } = await carla.write(room)
        for (const [who, one] of people.entries()) {
          kept += one.check(text, said[who])
          shown += said[who] ?? 0
          typed += one.typed
        }
        await delivered(backstage, room)
        expect(
          (await inApi(backstage, room)) === text,
          "the doc in the API is different",
        )
      })
    return `of ${typed} characters, the screen said ${shown} were saved, and ${kept} came back`
  })
}
