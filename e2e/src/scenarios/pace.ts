import type { Person, Room } from "@netunolabs/relay-client"
import * as Y from "yjs"
import type { OpenDoc } from "../../../packages/cli/src/cloud/smoke/open-doc.ts"
import { editAsAgent, paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { beat, Echo, judge, measured } from "../measure.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { alike, delivered, inApi } from "./doc.ts"
import type { Rig as FullRig } from "./rig.ts"
import { cool, newRoom, othersIn, reboot, Tab } from "./tab.ts"

type Rig = Pick<FullRig, "isFull">

/** The time limits, in ms, for 95% of the times. */
const LIMIT = { seen: 250, warm: 600, cold: 1_000, out: 5_000 }
const WRITER = "agent:writer"

const TEXT = "the wind turns, and the tide goes up "
/** How many characters one person types before the other goes on. */
const BURST = 25
const VISITS = 25
const PAGES = 20
const PAGE = TEXT.repeat(40)
const HALF = 1_450_000
const LARGE_VISITS = 3
const MESSAGES = 5
const EXPELLED = 10
const QUESTIONS = 20

const now = () => performance.now()
const SOON = { every: 1, ms: 20_000 }
const LATER = { every: 1, ms: 60_000 }

const tabsOf = <Names extends string[]>(
  backstage: Backstage,
  ...names: Names
) =>
  names.map((name) => new Tab(backstage, name)) as { [K in keyof Names]: Tab }

const leave = (tabs: Tab[]) => {
  for (const tab of tabs) tab.leave()
}

/** The drops of these tabs from here on: those of a void attempt stay with it. */
function dropsFrom(tabs: Tab[], room: string) {
  const before = tabs.map((tab) => tab.drops(room).length)
  return () => tabs.flatMap((tab, i) => tab.drops(room).slice(before[i]))
}

/** Types in a doc, and notes how long each character takes to reach the screen of the other person. */
function hand(from: OpenDoc, to: OpenDoc, times: number[]) {
  const [mine, theirs] = [from.view.doc, to.view.doc]
  if (!mine || !theirs) throw new Error("the doc did not open")
  const inFlight: { clock: number; at: number }[] = []
  theirs.on("update", () => {
    const seen = Y.getState(theirs.store, mine.clientID)
    for (; inFlight[0] && inFlight[0].clock <= seen; inFlight.shift())
      times.push(now() - inFlight[0].at)
  })
  return (letter: string) => {
    const at = now()
    from.type(letter)
    inFlight.push({ clock: Y.getState(mine.store, mine.clientID), at })
  }
}

async function letters(backstage: Backstage, step: Step, rig: Rig) {
  const { relayUrl } = backstage
  const room = newRoom()
  const count = rig.isFull ? 400 : 120
  let typed = 0
  const tabs = tabsOf(backstage, "ana", "bia")
  const [ana, bia] = tabs
  try {
    const [a, b] = await Promise.all([ana.write(room), bia.write(room)])

    await step("a character of one person reaches the other's screen", () => {
      const echo = new Echo(ana.enter(room), bia.enter(room), relayUrl)
      const drops = dropsFrom(tabs, room)
      return measured(rig, echo, async () => {
        const all: number[] = []
        const hands = [hand(a, b, all), hand(b, a, all)]
        const echoes: Promise<void>[] = []
        for (let i = 0; i < count; i++, typed++) {
          hands[Math.floor(i / BURST) % 2]?.(TEXT[i % TEXT.length] ?? "")
          await beat()
          if (i % 2) continue
          // Away from the characters: next to one, the event would wait for the room to save it.
          echoes.push(echo.once())
          await beat()
        }
        await until(() => all.length === count, "every character")
        await Promise.all(echoes)
        same(drops(), [], "nobody dropped")
        return { measures: [{ what: "character", all, most: LIMIT.seen }] }
      })
    })

    await step("both screens and the database have the same doc", async () => {
      await Promise.all([a.saved(), b.saved()])
      await alike([a, b])
      same(a.text.length, typed, "not one character more or less")
      await delivered(backstage, room, 20_000)
      same(await inApi(backstage, room), a.text, "the doc in the API")
    })
  } finally {
    leave(tabs)
  }
}

/** Someone enters a room, changes page twice and leaves. Says how long it takes for the rest to see. */
async function visit(backstage: Backstage, id: string, others: Room[]) {
  const carla = new Tab(backstage, "carla")
  await carla.login()
  const seen = async (is: (her: Person | undefined) => boolean) => {
    const herIn = (room: Room) =>
      othersIn(room).find(({ id }) => id === carla.person)
    const all = () => others.every((room) => is(herIn(room)))
    await until(all, "everyone seeing carla", SOON)
    return now()
  }
  try {
    const clicked = now()
    const room = carla.enter(id, { at: "home" })
    const isIn = until(() => room.get().me.level, "carla inside", SOON).then(
      now,
    )
    const [shown, inside] = await Promise.all([seen(Boolean), isIn])
    const moves: number[] = []
    for (const at of ["page 1", "page 2"]) {
      await beat()
      const moved = now()
      room.share({ at })
      const isAt = (her?: Person) => her?.connections[0]?.presence.at === at
      moves.push((await seen(isAt)) - moved)
    }
    same(carla.drops(id), [], "the drops of carla")
    const left = now()
    carla.leave()
    return {
      enter: Math.max(0, shown - inside),
      click: shown - clicked,
      moves,
      leave: (await seen((her) => !her)) - left,
    }
  } finally {
    carla.leave()
  }
}

async function presence(backstage: Backstage, step: Step, rig: Rig) {
  const id = newRoom()
  const tabs = tabsOf(backstage, "ana", "bia", "davi")
  const [ana, bia, davi] = tabs
  try {
    const rooms = [await ana.join(id), await bia.join(id), await davi.join(id)]
    await step("whoever enters, changes page and leaves is seen", () => {
      const echo = new Echo(ana.enter(id), bia.enter(id), backstage.relayUrl)
      const drops = dropsFrom(tabs, id)
      return measured(rig, echo, async () => {
        const visits: Awaited<ReturnType<typeof visit>>[] = []
        for (let i = 0; i < VISITS; i++) {
          await echo.times(3)
          visits.push(await visit(backstage, id, rooms))
        }
        same(drops(), [], "nobody dropped")
        const most = LIMIT.seen
        return {
          measures: [
            {
              what: "enter, beyond their own arrival",
              all: visits.map((v) => v.enter),
              most,
            },
            { what: "change", all: visits.flatMap((v) => v.moves), most },
            { what: "leave", all: visits.map((v) => v.leave), most },
            {
              what: "from the click until seen",
              all: visits.map((v) => v.click),
            },
          ],
        }
      })
    })
  } finally {
    leave(tabs)
  }
}

/** Opens a room as a click does: from the ticket until the doc can be written in. */
async function open(
  tab: Tab,
  room: string,
  text: string,
  conversation?: string,
) {
  await tab.login()
  const clicked = now()
  const doc = tab.doc(room)
  const chat = conversation ? tab.conversation(room, conversation) : null
  const isOpen = () => doc.isReady && doc.own.isEditable
  const isLoading = () => chat?.get().isLoading ?? false
  await until(() => isOpen() && !isLoading(), "the open room", LATER)
  const ms = now() - clicked
  expect(doc.text === text, "the room opened without the whole doc")
  same(tab.drops(room), [], "the drops on the way in")
  return ms
}

/** Empties the room and unloads it from memory, as after days with nobody. */
async function chill(backstage: Backstage, room: string) {
  await cool(backstage, room)
  await reboot(backstage, room)
}

async function opening(backstage: Backstage, step: Step, rig: Rig) {
  const [desk, pages] = [newRoom(), Array.from({ length: PAGES }, newRoom)]
  const tabs = tabsOf(backstage, "ana", "bia", "davi")
  const [ana, bia, davi] = tabs
  const openAll = async (echo: Echo) => {
    const carla = new Tab(backstage, "carla")
    const all: number[] = []
    try {
      for (const page of pages) {
        await echo.times(3)
        all.push(await open(carla, page, PAGE))
      }
      return all
    } finally {
      carla.leave()
    }
  }
  try {
    const [from, to] = [await bia.join(desk), await davi.join(desk)]
    const written = pages.map(async (page) => {
      const doc = await ana.write(page)
      doc.type(PAGE)
      await doc.saved()
    })
    await Promise.all(written)

    await step("opening a room with someone in it", () => {
      const echo = new Echo(from, to, backstage.relayUrl)
      return measured(rig, echo, async () => {
        const all = await openAll(echo)
        return { measures: [{ what: "open hot", all, most: LIMIT.warm }] }
      })
    })

    await step(
      "opening a cold room, which comes back from the database",
      () => {
        const echo = new Echo(from, to, backstage.relayUrl)
        ana.leave()
        return measured(rig, echo, async () => {
          await Promise.all(pages.map((page) => chill(backstage, page)))
          const all = await openAll(echo)
          return { measures: [{ what: "open cold", all, most: LIMIT.cold }] }
        })
      },
    )
  } finally {
    leave(tabs)
  }
}

async function large(backstage: Backstage, step: Step, rig: Rig) {
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  const visits: Tab[] = []
  const come = (text: string) => {
    const carla = new Tab(backstage, "carla")
    visits.push(carla)
    return open(carla, room, text, "chat").finally(() => carla.leave())
  }
  try {
    const [doc, chat] = [await ana.write(room), await ana.open(room)]
    await step(
      "with 3 MB and a conversation, it opens and nobody drops",
      async () => {
        for (const by of ["user:eva", "user:davi"])
          await editAsAgent(backstage, {
            ...{ room, agent: WRITER, name: "Writer", editor: 1, by },
            change: (body) => body.push([paragraph("a".repeat(HALF))]),
          })
        const isFull = () => doc.text.length > 2 * HALF
        await until(isFull, "the whole doc on ana's screen", {
          ms: 60_000,
          every: 250,
        })
        for (let i = 0; i < MESSAGES; i++) chat.post({ text: `message ${i}` })
        const isSaid = () => chat.get().messages.length === MESSAGES
        await until(isSaid, "the conversation")
        const { text } = doc
        const [warm, cold] = [[] as number[], [] as number[]]
        for (let i = 0; i < LARGE_VISITS; i++) warm.push(await come(text))
        same(ana.drops(room), [], "the drops of ana")
        await delivered(backstage, room, 60_000)
        ana.leave()
        for (let i = 0; i < LARGE_VISITS; i++) {
          await chill(backstage, room)
          cold.push(await come(text))
        }
        const measures = [
          { what: "open hot", all: warm },
          { what: "open cold", all: cold },
        ]
        return judge({ measures, more: { chars: text.length } }, rig)
      },
    )
  } finally {
    leave([ana, ...visits])
  }
}

async function expelled(backstage: Backstage, step: Step, rig: Rig) {
  const room = newRoom()
  const ana = new Tab(backstage, "ana")
  const names = Array.from({ length: EXPELLED }, (_, i) => `leo-${i}`)
  const people = tabsOf(backstage, ...names)
  const over = "closed not_found"
  const expel = async (tab: Tab, doc: OpenDoc) => {
    const decided = now()
    const since = () => now() - decided
    const isCut = () => tab.drops(room).length
    const isOver = () => tab.phases(room).at(-1) === over && !doc.view.doc
    const [cut, closed] = await Promise.all([
      until(isCut, `the drop of ${tab.name}`, SOON).then(since),
      until(isOver, `${tab.name} out`, SOON).then(since),
      backstage.allow(tab.person, room, null),
    ])
    return { cut, closed }
  }
  try {
    const mine = await ana.join(room)
    const docs = await Promise.all(people.map((tab) => tab.write(room)))
    await step(
      "whoever loses access leaves, and does not come back",
      async () => {
        const all = await Promise.all(
          people.map((tab, i) => expel(tab, docs[i] as OpenDoc)),
        )
        const asked = people.map((tab) => tab.tickets)
        await new Promise((r) => setTimeout(r, 3_000))
        const ends = new Set(people.map((tab) => tab.phases(room).at(-1)))
        same([...ends], [over], "how each screen was left")
        const again = people.map((tab) => tab.tickets)
        same(again, asked, "the tickets after they are out")
        same([othersIn(mine), ana.drops(room)], [[], []], "ana, alone")
        const measures = [
          { what: "nothing more arrives", all: all.map(({ cut }) => cut) },
          {
            ...{ what: "screen closed", all: all.map(({ closed }) => closed) },
            most: LIMIT.out,
          },
        ]
        return judge({ measures }, rig)
      },
    )
  } finally {
    leave([ana, ...people])
  }
}

async function firstWord(backstage: Backstage, step: Step, rig: Rig) {
  const { relayUrl } = backstage
  const room = newRoom()
  const tabs = tabsOf(backstage, "ana", "bia")
  const [ana, bia] = tabs
  try {
    const [chat] = await Promise.all([ana.open(room), bia.open(room)])
    const ask = async () => {
      const { length } = chat.get().messages
      const asked = now()
      chat.post({ text: "hi", to: [WRITER] })
      const isSpeaking = () => chat.get().answering.some((l) => l.parts.length)
      const isOver = () => chat.get().messages.length === length + 2
      // On a network that holds a packet, the first word and the last arrive together.
      const isHeard = () => isSpeaking() || isOver()
      await until(isHeard, "the first word", SOON)
      const ms = now() - asked
      await until(isOver, "the end")
      return ms
    }

    await step("the first word of the agent, only measured", () => {
      const echo = new Echo(ana.enter(room), bia.enter(room), relayUrl)
      return measured(rig, echo, async () => {
        const from = Date.now()
        const all: number[] = []
        for (let i = 0; i < QUESTIONS; i++) {
          await echo.times(2)
          all.push(await ask())
        }
        const { routes } = await backstage.metrics(from, Date.now())
        const inApi = routes.turn?.ms
        if (!inApi) throw new Error("the API did not measure the answers")
        return {
          measures: [
            { what: "first word", all },
            { what: "outside the API", all: all.map((ms) => ms - inApi.p50) },
          ],
          spreads: { "inside the API": inApi },
        }
      })
    })
  } finally {
    leave(tabs)
  }
}

/** Normal use, with a clock in hand. */
export async function pace(backstage: Backstage, step: Step, rig: Rig) {
  await letters(backstage, step, rig)
  await presence(backstage, step, rig)
  await opening(backstage, step, rig)
  await large(backstage, step, rig)
  await expelled(backstage, step, rig)
  await firstWord(backstage, step, rig)
}
