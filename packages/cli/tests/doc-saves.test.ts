import { type DocView, docIn } from "@netunolabs/relay-client/doc"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { ChaosAsk } from "../src/inspect/protocol.ts"
import { openStage, type Stage } from "./stage.ts"
import { type Tab, type Text, until } from "./tab.ts"

interface Writer {
  tab: Tab
  text: Text
  /** What their screen showed of the doc, in order. */
  views: DocView[]
}

async function writerOf(tab: Tab): Promise<Writer> {
  const text = await tab.text()
  const { it } = docIn(tab.room, { editorVersion: 1, atoms: [] })
  const views = [it.get()]
  it.subscribe(() => views.push(it.get()))
  return { tab, text, views }
}

const saysOf = ({ views }: Writer): string[] =>
  views.map(({ save }) => save).filter((save, i, all) => save !== all[i - 1])

const everOffered = ({ views }: Writer) =>
  views.some(({ unmerged }) => unmerged.length > 0)

const rest = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe("the real client in a real room", { timeout: 60_000 }, () => {
  let stage: Stage
  /** Its rooms only save when the API asks for the doc. */
  let late: Stage
  beforeAll(async () => {
    stage = await openStage()
    late = await openStage({}, { docSyncMs: 60_000 })
  }, 60_000)
  afterAll(async () => {
    await stage.stop()
    await late.stop()
  })

  /** Ana and bia in the same doc, with what the room has saved from each of them. */
  async function writing(
    room: string,
    { pair, relay } = stage,
  ): Promise<[ana: Writer, bia: Writer]> {
    const [ana, bia] = await Promise.all((await pair(room)).map(writerOf))
    if (!ana || !bia) throw new Error("ana or bia is missing")
    ana.text.write("[ana]")
    bia.text.write("[bia]")
    await until(() => ana.text.read().includes("[bia]"), "ana reads it")
    await until(() => bia.text.read().includes("[ana]"), "bia reads it")
    await relay.room(room).getDoc()
    await Promise.all([ana.text.saved(), bia.text.saved()])
    // The screen waits for a moment with no changes.
    await rest(1_200)
    for (const writer of [ana, bia])
      writer.views.splice(0, writer.views.length - 1)
    return [ana, bia]
  }

  /** What is left when the room crashes, for someone who opens the doc for the first time. */
  async function leftIn(
    room: string,
    { chaos, pair } = stage,
  ): Promise<string> {
    await chaos.provoke({ do: "crash", room })
    const [reader] = await pair(room)
    return (await reader.text()).read()
  }

  test("a person who types without a pause sees one status change, and the doc reaches everyone", async () => {
    const [ana, bia] = await writing("typing")
    const words = Array.from({ length: 24 }, (_, i) => `a${i} `)
    for (const word of words) {
      ana.text.write(word)
      await rest(200)
    }
    expect(ana.views.at(-1)?.save).toBe("saving")
    expect(saysOf(bia)).toEqual(["saved"])
    await ana.text.saved()
    expect(saysOf(ana)).toEqual(["saved", "saving", "saved"])
    const text = await leftIn("typing")
    for (const word of words) expect(text).toContain(word)
    expect([ana, bia].map((writer) => writer.text.read())).toEqual([text, text])
  })

  test.each([
    { do: "crash", room: "crash" },
    { do: "hibernate", room: "hibernate" },
  ] satisfies ChaosAsk[])(
    "what the room had not saved yet comes back by itself ($do)",
    async (ask) => {
      const [ana, bia] = await writing(ask.room, late)
      const from = ana.views.length
      ana.text.write("[still in memory]")
      await until(() => bia.text.read().includes("still in"), "bia reads it")
      expect(ana.views.at(-1)?.save).toBe("saving")
      await late.chaos.provoke(ask)
      // Next to what the room forgot.
      bia.text.write("[from bia]")
      await until(() => ana.text.read().includes("[from bia]"), "ana reads it")
      await until(async () => {
        const { text } = await late.relay.room(ask.room).getDoc()
        return text.default?.includes("[still in memory]")
      }, "the room has it again")
      await Promise.all([ana.text.saved(), bia.text.saved()])
      const saved = ana.views.slice(from).findIndex((v) => v.save === "saved")
      expect(saved).toBeGreaterThan(0)
      const text = await leftIn(ask.room, late)
      for (const words of ["[still in memory]", "[from bia]"])
        expect(text).toContain(words)
      expect([ana, bia].map((writer) => writer.text.read())).toEqual([
        text,
        text,
      ])
      expect([ana, bia].some(everOffered)).toBe(false)
    },
  )

  test("a newer editor midway does not hand back what everyone had already seen", async () => {
    const [ana, bia] = await writing("editor")
    ana.text.write("[in the room]")
    await until(() => bia.text.read().includes("[in the room]"), "bia reads it")
    await stage.relay.room("editor").setEditorVersion(2)
    await until(
      () => ana.views.at(-1)?.status.phase === "readonly",
      "ana becomes read-only",
    )
    await ana.text.saved()
    expect(ana.text.read()).toContain("[in the room]")
    expect([ana, bia].some(everOffered)).toBe(false)
  })

  test("a person who leaves with unsaved characters leaves them in the room", async () => {
    const [ana, bia] = await writing("leaving")
    ana.text.write("[the last one]")
    ana.tab.leave()
    await until(
      () => bia.text.read().includes("[the last one]"),
      "bia reads it",
    )
    // The room saves when it sees ana leave, right after it passes on what ana sent.
    await until(() => !bia.tab.others.includes("ana"), "ana leaves")
    expect(await leftIn("leaving")).toContain("[the last one]")
  })
})
