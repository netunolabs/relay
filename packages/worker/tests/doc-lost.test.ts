import { evictDurableObject } from "cloudflare:test"
import { DOC } from "@netunolabs/relay-contract"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { LIMITS } from "../src/doc/limits.ts"
import {
  bodyOf,
  brokenIn,
  DocPeer,
  delivered,
  editOn,
  erasing,
  limits,
  NEVER,
  onDisk,
  opensInOrder,
  pace,
  pair,
  patch,
  replay,
  roomText,
  rowsOf,
  textOf,
  within,
} from "./doc-peer.ts"
import {
  abort,
  expire,
  type FakeApi,
  info,
  limit,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
  for (const level of ["info", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** The room vanishes from memory, and the connections stay. */
const doze = (name: string) => evictDurableObject(stubOf(name))

/** Ana writes "cde", Bia sees it, and none of it is saved. */
async function unsaved(name: string) {
  const [ana, bia] = await pair(name)
  ana.type("cde")
  await bia.shows("abcde")
  return [ana, bia] as const
}

describe("a room that crashes between passing on and saving", () => {
  test("did not say it saved, and whoever wrote gives back what it lost", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    await abort(name)
    await Promise.all([ana.out(), bia.out()])
    expect(await roomText(name)).toBe("ab")
    expect(ana.savedUpTo).toBe(ana.sent - 3)
    const disk = await onDisk(name)
    expect([ana, bia].flatMap((p) => brokenIn(disk, p))).toEqual([])
    const again = await bia.back()
    await again.ready()
    // Ana's characters stay on Bia's screen, and Bia does not send them as hers.
    expect([again.text, await roomText(name)]).toEqual(["abcde", "ab"])
    expect([again.refused, again.closed]).toEqual([undefined, null])
    const back = await ana.back()
    await back.ready()
    expect([back.text, await roomText(name)]).toEqual(["abcde", "abcde"])
    const { clientID } = ana.doc
    await until(() => (again.sure.get(clientID) ?? 0) > 1, "heard")
    expect(again.sure.get(clientID)).toBe(4)
  })

  test("asleep with the connections open, asks everyone for what they have", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    const leo = await DocPeer.join(name, "user:leo", {
      claims: { level: "read" },
    })
    ana.type("f")
    await until(() => [bia, leo].every((p) => p.text === "abcdef"), "seen")
    const asked = [ana, bia, leo].map((p) => p.asked)
    await doze(name)
    await until(async () => (await roomText(name)) === "abcdef", "back")
    await Promise.all([ana.saved(), bia.saved()])
    expect([ana, bia, leo].map((p) => p.asked)).toEqual(asked.map((n) => n + 1))
    await until(() => leo.sure.get(ana.doc.clientID) === 5, "leo heard")
    expect([ana, bia, leo].map((p) => p.closed)).toEqual([null, null, null])
  })

  test("after sleeping, a new edit does not confirm the one that was lost", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    const lost = ana.sent
    ana.answersAsk = false
    const { asked } = ana
    await doze(name)
    ana.body.delete(0, 1)
    await until(() => ana.asked > asked, "asked")
    bia.type("!")
    ana.save()
    await wait(100)
    expect(ana.savedUpTo).toBeLessThan(lost)
    ana.push(ana.state, "all")
    await ana.saved()
    // Bia's waits for the characters that Ana gives back, and only then goes in.
    await until(() => ana.text.includes("!"), "bia's too")
    expect(await roomText(name)).toBe(ana.text)
    expect([...ana.text].sort().join("")).toBe("!bcde")
  })

  test("nor does what the author gives back confirm what was lost, if the room saves another person's edit before it", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    const lost = ana.sent
    ana.answersAsk = false
    const { asked } = ana
    await doze(name)
    await pace(name, NEVER)
    ana.body.delete(0, 1)
    await until(() => ana.asked > asked, "asked")
    bia.body.insert(0, "!")
    await ana.shows("!bcde")
    ana.held = []
    ana.body.insert(0, "x")
    ana.held = null
    const heard = bia.saves.length
    ana.push(ana.state, "all")
    await bia.shows("x!bcde")
    // The "x" attaches to Bia's "!", which the room saves first. Ana's still waits.
    expect(bia.saves.length).toBe(heard + 1)
    expect(await within(name, (o) => o.unsaved.size)).toBe(1)
    expect(ana.savedUpTo).toBeLessThan(lost)
    ana.save()
    await ana.saved()
    expect(brokenIn(await onDisk(name), ana)).toEqual([])
    expect(await roomText(name)).toBe("x!bcde")
  })

  test("nor if the room refuses what the author gives back", async () => {
    const name = wiki()
    const [ana] = await unsaved(name)
    const lost = ana.sent
    ana.answersAsk = false
    const { asked } = ana
    await doze(name)
    ana.body.delete(0, 1)
    await until(() => ana.asked > asked, "asked")
    await limit(name, { maxDayBytes: 1 })
    ana.push(ana.state, "all")
    expect(await ana.refusal()).toMatchObject({ code: "day", n: ana.sent })
    expect(ana.savedUpTo).toBeLessThan(lost)
    expect(await roomText(name)).toBe("b")
  })

  test("and whoever wrote leaves before answering: another tab of the same person gives it back", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const two = await ana.back({ claims: { sid: "s2" } })
    await two.ready()
    await pace(name, 120_000)
    ana.type("cde")
    await Promise.all([bia.shows("abcde"), two.shows("abcde")])
    ana.answersAsk = false
    await doze(name)
    ana.leave()
    await until(async () => (await roomText(name)) === "abcde", "given back")
    expect([bia.refused, two.refused]).toEqual([undefined, undefined])
  })

  test("and whoever wrote is gone: nobody heard that it was saved", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    ana.answersAsk = false
    await doze(name)
    ana.leave()
    await until(() => bia.asked > 1, "asked")
    bia.save()
    await bia.saved()
    expect(await roomText(name)).toBe("ab")
    expect(ana.savedUpTo).toBeLessThan(ana.sent)
    expect(bia.sure.get(ana.doc.clientID)).toBe(1)
  })
})

describe("a room that crashes between saving and delivering", () => {
  test("delivers each entry once, with its number, author and time", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    api.sync = "drop-ack"
    ana.save()
    await Promise.all([ana.saved(), bia.saved()])
    const [row] = await within(name, (o) => o.log.last(1))
    // The API keeps it, and the room does not know.
    await expire(name)
    expect(api.log(name)).toHaveLength(row?.seq ?? 0)
    expect((await info(name, DOC)).pending).toBe(1)
    await abort(name)
    api.sync = "ok"
    expect(await roomText(name)).toBe("abcde")
    await expire(name)
    const log = api.log(name)
    expect(log.at(-1)).toEqual(row)
    expect(log.map((e) => e.seq)).toEqual(log.map((_, i) => i + 1))
    expect(textOf(replay(log))).toBe("abcde")
    const back = await ana.back()
    await back.ready()
    expect((await info(name, DOC)).seq).toBe(row?.seq)
  })
})

describe("what was done around a character that the room lost", () => {
  /** Bia comes back first, with what she did to Ana's characters, and Ana is not back yet. */
  async function alone(name: string, work: (peer: DocPeer) => void) {
    const [ana, bia] = await unsaved(name)
    bia.held = []
    work(bia)
    const { state } = bia
    await abort(name)
    await Promise.all([ana.out(), bia.out()])
    const again = await bia.back({ state, stubborn: true })
    await until(() => again.asked > 0, "asked")
    return [ana, again] as const
  }

  test("when written, waits for it, and gets in when it comes back", async () => {
    const name = wiki()
    const [ana, bia] = await alone(name, (p) => p.type("!"))
    bia.type("?")
    bia.save()
    await wait(100)
    expect([bia.savedUpTo, bia.refused]).toEqual([0, undefined])
    expect(await roomText(name)).toBe("ab")
    const back = await ana.back()
    await bia.saved()
    for (const peer of [back, bia]) await peer.shows("abcde!?")
    await delivered(name)
    expect(opensInOrder(api.log(name))).toBe(true)
    expect(textOf(replay(api.log(name)))).toBe("abcde!?")
  })

  test("when written, also gets in when the two wait for each other", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    ana.body.insert(0, "x")
    bia.type("y")
    for (const peer of [ana, bia]) await peer.shows("xaby")
    expect(await within(name, (o) => o.unsaved.size)).toBe(2)
    for (const peer of [ana, bia]) peer.held = []
    ana.type("1")
    bia.body.insert(0, "2")
    await abort(name)
    await Promise.all([ana.out(), bia.out()])
    const backs = await Promise.all([ana, bia].map((p) => p.back()))
    for (const peer of backs) await peer.shows("2xaby1")
    await Promise.all(backs.map((p) => p.saved()))
    expect(backs.map((p) => p.refused)).toEqual([undefined, undefined])
    expect(await roomText(name)).toBe("2xaby1")
    await delivered(name)
    expect(opensInOrder(api.log(name))).toBe(true)
    expect(textOf(replay(api.log(name)))).toBe("2xaby1")
  })

  test("when written, is refused if it does not come back, and not even a new edit confirms it", async () => {
    const name = wiki()
    const [, bia] = await alone(name, (p) => p.type("!"))
    // Without bringing the alarm forward: the room saves before the sweep refuses.
    await patch(name, { limits: { ...LIMITS, lostMs: 0 } })
    bia.body.delete(0, 1)
    bia.save()
    expect(await bia.refusal()).toMatchObject({ code: "gap" })
    expect([bia.savedUpTo, await roomText(name)]).toEqual([0, "b"])
    expect(bia.closed).toBeNull()
  })

  test("when deleted, does not count as saved while it may come back", async () => {
    const name = wiki()
    const [ana, bia] = await alone(name, (p) => p.body.delete(2, 2))
    // What does not depend on the character gets in at once.
    bia.body.insert(0, "!")
    await until(async () => (await roomText(name)) === "!ab", "enters")
    bia.save()
    await wait(100)
    expect([bia.savedUpTo, bia.refused]).toEqual([0, undefined])
    const back = await ana.back({ stubborn: true })
    await bia.saved()
    for (const peer of [back, bia]) await peer.shows("!abe")
    expect(await roomText(name)).toBe("!abe")
    await delivered(name)
    expect(opensInOrder(api.log(name))).toBe(true)
  })

  test("when deleted, counts as saved if it takes long, and still holds when it comes back", async () => {
    const name = wiki()
    const [ana, bia] = await alone(name, (p) => p.body.delete(2, 2))
    await limits(name, { lostMs: 0 })
    await bia.saved()
    expect(bia.refused).toBeUndefined()
    const back = await ana.back({ stubborn: true })
    for (const peer of [back, bia]) await peer.shows("abe")
    await until(async () => (await roomText(name)) === "abe", "erased")
  })
})

describe("an `all` with what does not belong to its sender", () => {
  test("does not save the characters that the room lost in another person's name", async () => {
    const name = wiki()
    const [ana, bia] = await unsaved(name)
    const { state } = bia
    await abort(name)
    await Promise.all([ana.out(), bia.out()])
    const again = await DocPeer.open(name, "user:bia", { state })
    expect(await again.refusal()).toMatchObject({ code: "conflict" })
    expect([await roomText(name), again.savedUpTo]).toEqual(["ab", 0])
  })

  test("nor keeps on the page what it deletes and nobody has", async () => {
    const name = wiki()
    const [ana, bia] = await pair(name)
    const rows = await rowsOf(name)
    bia.push(erasing(ana.doc.clientID, [[9, 3]]), "all")
    bia.push(erasing(77, [[0, 3]]), "all")
    bia.type("c")
    await ana.shows("abc")
    const heard = ana.saves.length
    ana.save()
    await until(() => ana.saves.length > heard, "saved")
    expect(await rowsOf(name)).toBe(rows + 1)
    expect([bia.savedUpTo < bia.sent, bia.refused]).toEqual([true, undefined])
    await expire(name)
    expect(opensInOrder(api.log(name))).toBe(true)
    const caio = await DocPeer.join(name, "user:caio")
    const edit = editOn(caio.doc, (d) => bodyOf(d).insert(0, "!"))
    caio.push(edit)
    await caio.saved()
    expect(await roomText(name)).toBe("!abc")
  })
})
