import { fromBase64, SUBPROTOCOL } from "@netunolabs/relay-contract"
import type { Locator, Page } from "playwright"
import * as Y from "yjs"
import { editAsAgent, paragraph } from "../api/edits.ts"
import { workspaceRoom } from "../api/tree.ts"
import { delivered, inApi } from "../scenarios/doc.ts"
import { expect, same } from "../steps.ts"
import { keepShell, OFFLINE, type Screen, until } from "./screen.ts"
import type { Scenario, Stage } from "./stage.ts"
import { growing, moving, returning } from "./workspace.ts"

const alike = (...screens: Screen[]) =>
  until(async () => {
    const texts = await Promise.all(screens.map((s) => s.text()))
    return new Set(texts).size === 1
  }, "everyone to see the same")

const times = (text: string, part: string) => text.split(part).length - 1

const caretOf = (editor: Locator, name: string) =>
  editor.locator(".collaboration-carets__label", { hasText: name })

/** The blocks of the main text, as the room has them. */
async function blocksOf({ backstage, room }: Stage): Promise<string[]> {
  const { data } = await backstage.relay.room(room).getDoc()
  const doc = new Y.Doc()
  Y.applyUpdate(doc, fromBase64(data))
  const blocks = doc.getXmlFragment("default").toArray()
  return blocks.map((b) => (b instanceof Y.XmlElement ? b.nodeName : ""))
}

const typing: Scenario = async ({ open }) => {
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  await ana.type("Good morning. ")
  await bia.sees("Good morning.")
  await bia.toEnd()
  await Promise.all([
    ana.page.keyboard.type("tide ".repeat(20), { delay: 8 }),
    bia.page.keyboard.type("moon ".repeat(20), { delay: 10 }),
  ])
  await alike(ana, bia)
  const letters = [...(await ana.text())].filter((c) => c.trim()).sort()
  const want = [
    ...`Goodmorning.${"tide".repeat(20)}${"moon".repeat(20)}`,
  ].sort()
  same(letters.join(""), want.join(""), "the characters")
  const caret = (on: Screen, name: string) => caretOf(on.editor, name)
  await Promise.all([caret(ana, "bia").waitFor(), caret(bia, "ana").waitFor()])
  same(await caret(ana, "ana").count(), 0, "a second copy of her own cursor")
  await ana.says("Save status", "Saved")
  await bia.page.close()
  await until(
    async () => !(await caret(ana, "bia").count()),
    "the cursor to leave",
  )
}

const undo: Scenario = async ({ open, computer }) => {
  const hers = await computer()
  await keepShell(hers)
  const [ana, bia] = [await open("ana", { on: hers }), await open("bia")]
  const both = [ana, bia]
  const reads = (want: string) => Promise.all(both.map((s) => s.reads(want)))
  const back = () => ana.editor.press("ControlOrMeta+z")

  await ana.type("from ana ")
  await bia.sees("from ana ")
  await bia.type("from bia ")
  await ana.sees("from bia ")
  await ana.tool("Undo").click()
  await reads("from bia ")
  // What the other person wrote is never undone, no matter how many times she tries.
  for (let i = 0; i < 3; i++) await back()
  await reads("from bia ")
  await ana.editor.press("ControlOrMeta+Shift+z")
  await reads("from ana from bia ")

  await ana.tool("Heading").click()
  await bia.editor.locator("h2").waitFor()
  await back()
  await bia.editor.locator("h2").waitFor({ state: "detached" })

  await hers.setOffline(true)
  await ana.says("Connection", OFFLINE)
  await ana.type("gone ")
  await back()
  await ana.type("stays ")
  await bia.type("meanwhile ")
  await hers.setOffline(false)
  await ana.says("Save status", "Saved")
  await alike(ana, bia)
  await back()
  await reads("from ana from bia meanwhile ")
  await ana.says("Save status", "Saved")
  same(await ana.page.getByLabel("Unmerged text").count(), 0, "unmerged text")
}

const fields: Scenario = async (stage) => {
  const { open, backstage, room } = stage
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  await ana.type("in the body")
  await bia.type("in the notes", bia.notes)
  await Promise.all([
    bia.sees("in the body"),
    ana.sees("in the notes", ana.notes),
    caretOf(ana.notes, "bia").waitFor(),
    caretOf(bia.editor, "ana").waitFor(),
  ])
  same(
    await caretOf(ana.editor, "bia").count(),
    0,
    "the cursor in the other field",
  )
  // Each field has its own history: an undo in the notes does not touch the body.
  await ana.type(" and more", ana.notes)
  await bia.sees("in the notes and more", bia.notes)
  await ana.notes.press("ControlOrMeta+z")
  await bia.reads("in the notes", bia.notes)
  same(await bia.text(), "in the body", "the body")
  await ana.page.reload()
  await ana.ready()
  await Promise.all([
    ana.reads("in the body"),
    ana.reads("in the notes", ana.notes),
  ])
  await delivered(backstage, room)
  same(
    await inApi(backstage, room, "notes"),
    "in the notes",
    "what the API has",
  )
}

const reader: Scenario = async (stage) => {
  const { open } = stage
  const ana = await open("ana")
  await ana.type("only ana writes")
  const leo = await open("leo", { level: "read" })
  await leo.sees("only ana writes")
  await leo.says("Connection", "Read-only")
  // He shows up for the others, and nothing he does leaves his tab.
  await ana.here("leo").waitFor()
  await leo.editor.click()
  await leo.page.keyboard.type("SHOULD NOT")
  await leo.editor.press("ControlOrMeta+z")
  expect(await leo.tool("Bold").isDisabled(), "leo's toolbar")
  same(await leo.message.count(), 0, "the message box")
  await leo.button("Nudge the room").click()
  await ana.type(", and nobody else")
  await leo.reads("only ana writes, and nobody else")
  await leo.says("Connection", "Read-only")
  // Once he is gone from ana's screen, everything his tab sent has already passed.
  await leo.page.close()
  await ana.here("leo").waitFor({ state: "detached" })
  same(await ana.text(), "only ana writes, and nobody else", "the doc")
  same(await ana.status("Notice"), "", "the notice")
}

const nudge: Scenario = async ({ open, backstage, room }) => {
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  await ana.button("Nudge the room").click()
  await bia.says("Notice", "ana nudged")
  const fromApi = (options?: { to: string[] }) =>
    backstage.relay.room(room).broadcast({ type: "nudge" }, options)
  await fromApi({ to: ["user:ana"] })
  await fromApi()
  // Events arrive in order: the last one shows if any reached the wrong person.
  await Promise.all([
    ana.says("Notice", "The API nudged, The API nudged"),
    bia.says("Notice", "ana nudged, The API nudged"),
  ])
}

const signOut: Scenario = async ({ open, computer }) => {
  const [bia, hers] = [await open("bia"), await computer()]
  await keepShell(hers)
  const [one, two] = [
    await open("ana", { on: hers }),
    await open("ana", { on: hers }),
  ]
  await one.type("for the room ")
  await Promise.all([two.sees("for the room"), bia.sees("for the room")])
  await one.says("Save status", "Saved")
  await hers.setOffline(true)
  await two.says("Connection", OFFLINE)
  await two.type("secret ")
  await two.message.fill("a secret message")
  await two.page.keyboard.press("Enter")
  await two.says("Save status", "Kept in this browser")
  await one.button("Sign out").click()
  for (const tab of [one, two]) await tab.says("Connection", "You signed out")
  // Only the mark that someone signed out is left, without the name.
  const left = (tab: Screen) =>
    tab.page.evaluate(async () => {
      const all = await indexedDB.databases()
      return [...all.map(({ name }) => name), ...Object.keys(localStorage)]
    })
  await until(
    async () =>
      (await left(two)).every((n) => n?.startsWith("realtime1:epoch:")),
    "the browser to forget",
  )
  await hers.setOffline(false)
  await two.page.reload()
  await two.ready()
  await two.sees("for the room")
  await two.says("Connection", "Connected")
  await two.chat.getByText("Opening…").waitFor({ state: "detached" })
  // If anything from before still left this tab, it would reach bia before this.
  await two.type("back again")
  await bia.sees("back again")
  for (const tab of [two, bia]) {
    expect(!(await tab.text()).includes("secret"), "the text stayed")
    same(await tab.chat.getByRole("listitem").count(), 0, "the message")
  }
}

const outdated: Scenario = async ({ open, room, workspace }) => {
  const ana = await open("ana", {
    stays: false,
    prepare: async (page) => {
      await page.addInitScript((now) => {
        const Real = WebSocket
        window.WebSocket = class extends Real {
          constructor(url: string | URL, protocols: string | string[] = []) {
            const old = (p: string) => (p === now ? "realtime.v0" : p)
            super(url, [protocols].flat().map(old))
          }
        }
      }, SUBPROTOCOL)
    },
  })
  for (const which of ["Connection", "Workspace connection"])
    await ana.says(which, "There is a new version. Reload the page")
  // Longer than the wait between two attempts of a client that kept trying.
  await ana.page.waitForTimeout(4_000)
  const once = [room, workspaceRoom(workspace)]
  same(ana.tickets.sort(), once, "one ticket per room")
}

const offline: Scenario = async ({ open, computer, backstage, room }) => {
  const [ana, hers] = [await open("ana"), await computer()]
  await keepShell(hers)
  const [one, two] = [
    await open("bia", { on: hers }),
    await open("bia", { on: hers }),
  ]
  await ana.type("shared ")
  await Promise.all([one.sees("shared"), two.sees("shared")])
  await one.says("Save status", "Saved")
  await two.says("Save status", "Saved")
  await hers.setOffline(true)
  for (const tab of [one, two]) await tab.says("Connection", OFFLINE)
  await one.type("from-first ")
  await two.type("from-second ")
  for (const tab of [one, two])
    await tab.says("Save status", "Kept in this browser")
  // A character takes a few milliseconds to reach the disk, and nobody closes a tab that fast.
  await two.page.waitForTimeout(500)
  // The second tab is gone for good: its text only exists on disk.
  await two.page.close()
  const fell = one.page.getByText("The connection dropped")
  await fell.waitFor()
  await one.page.reload()
  await one.ready()
  await Promise.all([one.sees("from-first"), one.sees("from-second")])
  await one.type("later ")
  await ana.type("meanwhile ")
  await hers.setOffline(false)
  await one.says("Save status", "Saved")
  await fell.waitFor({ state: "detached" })
  await alike(ana, one)
  const text = await ana.text()
  for (const word of ["shared", "from-first", "from-second", "later"])
    same(times(text, word), 1, word)
  same(times(text, "meanwhile"), 1, "what ana wrote")
  same(await one.page.getByLabel("Unmerged text").count(), 0, "unmerged text")
  await delivered(backstage, room)
  same(await inApi(backstage, room), text, "what the API has")
}

const noDatabase: Scenario = async ({ open }) => {
  const ana = await open("ana")
  const broken = (page: Page) =>
    page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new Error("no database")
      }
    })
  const silent = (page: Page) =>
    page.addInitScript(() => {
      IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest
    })
  const warned = (s: Screen) =>
    s.page.getByText("This browser keeps no copy").waitFor()
  const timed = async (
    name: string,
    prepare: (page: Page) => Promise<unknown>,
  ) => {
    const began = performance.now()
    const screen = await open(name, { prepare })
    return { screen, ms: Math.round(performance.now() - began) }
  }
  const { screen: bia, ms: fast } = await timed("bia", broken)
  const { screen: carla, ms: slow } = await timed("carla", silent)
  await Promise.all([warned(bia), warned(carla)])
  same(await ana.page.getByText("keeps no copy").count(), 0, "ana's notice")
  await bia.type("one ")
  await ana.sees("one ")
  await carla.sees("one ")
  await carla.type("two ")
  await Promise.all([ana.sees("one two"), bia.sees("one two")])
  await carla.says("Save status", "Saved")
  // There are two databases, and each has 3 s to answer: one after the other would take 6.
  expect(slow - fast < 4_500, `stuck, it took ${slow} ms, not ${fast}`)
  return `stuck, it opened in ${slow} ms, not ${fast}`
}

const oldEditor: Scenario = async (stage) => {
  const { open } = stage
  const [ana, carla] = [await open("ana"), await open("carla", { editor: "1" })]
  await carla.type("written in the old one")
  await ana.sees("written in the old one")
  await ana.toEnd()
  await ana.page.keyboard.press("Enter")
  await ana.tool("Callout").click()
  await ana.page.keyboard.type("careful")
  const locked = "This editor is old. Reload the page to write"
  await carla.says("Doc connection", locked)
  await carla.page.getByRole("alert").waitFor()
  await ana.says("Save status", "Saved")
  // The editor always keeps an empty paragraph at the end.
  const kept = ["paragraph", "callout", "paragraph"]
  const [still, gone] = [
    async () => same(await blocksOf(stage), kept, "the blocks of the doc"),
    async () => !(await carla.text()).includes("NOT"),
  ]
  await still()
  await carla.editor.click()
  await carla.page.keyboard.type("SHOULD NOT")
  await carla.page.reload()
  await carla.says("Doc connection", locked)
  await carla.sees("written in the old one")
  expect(await gone(), "a locked editor wrote")
  await still()
  // What the others do still arrives, around the hidden block.
  await ana.editor.getByText("careful").click()
  await ana.page.keyboard.press("End")
  await ana.page.keyboard.type(", folks")
  await ana.says("Save status", "Saved")
  await carla.page.goto(carla.page.url().replace("editor=1", "editor=2"))
  await carla.sees("careful, folks")
  await carla.type("see you")
  await ana.sees("see you")
  await still()
}

const brokenList: Scenario = async (stage) => {
  const { backstage, open, room } = stage
  const [ana, bia] = [await open("ana"), await open("bia")]
  const both = [ana, bia]
  await ana.type("ana")
  await bia.type("bia")
  await alike(ana, bia)
  const nest = (name: string, kid: Y.XmlElement | Y.XmlText) => {
    const block = new Y.XmlElement(name)
    block.insert(0, [kid])
    return block
  }
  // An item that starts with a heading: the editor wants a line before it.
  const title = () => nest("heading", new Y.XmlText("groceries"))
  const change = (body: Y.XmlFragment) =>
    body.insert(0, [nest("bulletList", nest("listItem", title()))])
  const edit = { room, by: "user:ana", agent: "agent:writer", change }
  await editAsAgent(backstage, { ...edit, name: "Writer", editor: 2 })
  for (const { editor } of both) await editor.locator("li p").first().waitFor()
  // Nobody clicks: whoever was writing goes on, with the cursor where it was.
  await ana.page.keyboard.type(" and more")
  await bia.page.keyboard.type(" as well")
  await alike(ana, bia)
  for (const { editor } of both) {
    same(await editor.locator("li p").count(), 1, "the missing line")
    same(
      await editor.locator("li h1, li h2").count(),
      1,
      "the heading of the item",
    )
  }
  const text = await ana.text()
  for (const part of ["groceries", " and more", " as well"])
    expect(text.includes(part), `missing "${part}" in "${text}"`)
}

const fullText: Scenario = async (stage) => {
  const { backstage, open, room } = stage
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  const edit = (by: string, change: (body: Y.XmlFragment) => void) => {
    const ask = { room, by, name: "Writer", editor: 2, change }
    return editAsAgent(backstage, { ...ask, agent: "agent:writer" })
  }
  const fill = (by: string, blocks: number, letter: string) =>
    edit(by, (body) =>
      body.push(
        Array.from({ length: blocks }, () => paragraph(letter.repeat(10_000))),
      ),
    )
  for (const [i, by] of ["user:davi", "user:eva"].entries())
    await fill(by, 146, "ab"[i] ?? "")
  await Promise.all([ana.sees("b".repeat(10_000)), bia.sees("bbb")])

  const unmerged = ana.page.getByRole("region", { name: "Unmerged text" })
  await ana.toEnd()
  await ana.page.keyboard.insertText("x".repeat(100_000))
  await unmerged.getByText("it did not fit in the doc").waitFor()
  await ana.says("Doc connection", "Connected")
  expect(
    !(await ana.text()).includes("x"),
    "what did not fit stayed on the screen",
  )
  same(await bia.status("Doc connection"), "Connected", "bia")

  await fill("user:fabio", 6, "c")
  const full = ana.page.getByText("This doc is full")
  await Promise.all([full.waitFor(), ana.sees("ccc")])
  await ana.type("NO ROOM")
  expect(
    !(await ana.text()).includes("NO ROOM"),
    "full, it still let her write",
  )
  // The last character of the last block.
  await ana.page.keyboard.press("Backspace")
  await until(
    async () => (await bia.text()).endsWith(`\n${"c".repeat(9_999)}`),
    "bia to see the character go",
  )
  await ana.editor.press("ControlOrMeta+a")
  await ana.page.keyboard.press("Backspace")
  await full.waitFor({ state: "detached" })

  // With a block it does not know, the editor takes nothing: the unmerged text waits for it.
  const strange = (body: Y.XmlFragment) =>
    body.insert(0, [new Y.XmlElement("mystery")])
  await edit("user:fabio", strange)
  await ana.page.getByText("a block that this editor does not know").waitFor()
  await ana.button("Put at the end of the doc").click()
  expect(await unmerged.isVisible(), "the unmerged text left without going in")
  await edit("user:fabio", (body) => body.delete(0, 1))
  await ana.page.reload()
  // The copy in this browser may still have the block, until the room says that it is gone.
  await until(() => ana.tool("Bold").isEnabled(), "the editor to open")
  await ana.button("Put at the end of the doc").click()
  await bia.sees("x".repeat(100_000))
  await unmerged.waitFor({ state: "detached" })
  await ana.says("Save status", "Saved")
}

const strangeName: Scenario = async ({ open }) => {
  const { page } = await open("李")
  await page.getByText(/^You are person-\d+\./).waitFor()
}

const stream: Scenario = async ({ backstage, open }) => {
  const say = (word: string) => backstage.agents.say("agent:writer", word)
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  const answer = (s: Screen, status: string) =>
    s.chat.locator(`li[data-status="${status}"]`, { hasText: "writer" })
  const reads = (s: Screen, text: string, status = "answering") =>
    answer(s, status).getByText(text, { exact: true }).waitFor()
  const asked = "/dictate count to three"
  await ana.message.pressSequentially(asked)
  await bia.chat.getByText("ana typing…").waitFor()
  same(await bia.help.getByText("typing…").count(), 0, "the other conversation")
  await ana.page.keyboard.press("Enter")
  await answer(bia, "answering").waitFor()
  await say("one, ")
  await Promise.all([reads(ana, "one,"), reads(bia, "one,")])
  const carla = await open("carla")
  await reads(carla, "one,")
  await say("two, ")
  const all = [ana, bia, carla]
  await Promise.all(all.map((s) => reads(s, "one, two,")))
  await carla.button("Stop").click()
  await Promise.all(all.map((s) => reads(s, "one, two,", "stopped")))
  await ana.chat.getByText("Stopped by carla").waitFor()
  await bia.message.fill("/search tides")
  await bia.page.keyboard.press("Enter")
  await Promise.all(all.map((s) => reads(s, "You said: /search tides", "done")))
  same(await ana.chat.locator("li").count(), 4, "the messages")
  same(await ana.help.locator("li").count(), 0, "the other conversation")
}

const queue: Scenario = async ({ backstage, open }) => {
  const say = (word: string | null) =>
    backstage.agents.say("agent:writer", word)
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  const both = [ana, bia]
  const line = (s: Screen, text: string, status = "") =>
    s.chat.locator(status ? `li[data-status="${status}"]` : "li", {
      hasText: text,
    })
  const waits = (s: Screen, text: string) =>
    line(s, text).getByText("Waiting for writer")
  const send = async (s: Screen, text: string) => {
    await s.message.fill(text)
    await s.page.keyboard.press("Enter")
  }
  await send(ana, "/dictate count to three")
  await say("one, ")
  await Promise.all(both.map((s) => line(s, "one,", "answering").waitFor()))

  const asked: [Screen, string][] = [
    [bia, "what about the tide?"],
    [ana, "my mistake"],
    [ana, "and the moon?"],
  ]
  for (const [who, text] of asked) {
    await send(who, text)
    await Promise.all(both.map((s) => waits(s, text).waitFor()))
  }
  // Someone who enters now also sees the queue, and anyone in the room can take a message out of it.
  const carla = await open("carla")
  await waits(carla, "my mistake").waitFor()
  const all = [...both, carla]
  await line(carla, "my mistake")
    .getByRole("button", { name: "Take out of the queue" })
    .click()
  await Promise.all(
    all.map((s) => waits(s, "my mistake").waitFor({ state: "detached" })),
  )

  // Stop is only for the current answer: what was waiting becomes a single answer.
  await bia.button("Stop").click()
  const together = "You said: what about the tide? | and the moon?"
  await Promise.all(all.map((s) => line(s, together, "done").waitFor()))
  await line(ana, "one,", "stopped").getByText("Stopped by bia").waitFor()
  for (const s of all) {
    same(await s.chat.locator("li").count(), 6, `the messages of ${s.name}`)
    same(await s.chat.getByText("Waiting for").count(), 0, "the queue")
    same(await s.button("Ask again").count(), 0, "a request already superseded")
  }

  await send(bia, "/dictate once more")
  await say("oops")
  await line(bia, "oops", "answering").waitFor()
  await bia.button("Stop").click()
  // The stopped answer still hears the dictation, until the API knows that someone stopped it.
  const started = () => backstage.agents.started("agent:writer")
  const before = await started()
  await ana.button("Ask again").click()
  await until(
    async () => (await started()) > before,
    "the new request to start",
  )
  await say("got it")
  await Promise.all(all.map((s) => line(s, "got it", "answering").waitFor()))
  for (const s of all)
    same(await s.button("Ask again").count(), 0, "a second request")
  await say(null)
  await Promise.all(all.map((s) => line(s, "got it", "done").waitFor()))
  await line(carla, "oops", "stopped").waitFor()
  same(await carla.chat.locator("li").count(), 9, "the messages, at the end")
}

export const SCENARIOS: [name: string, run: Scenario][] = [
  ["two people type together, and each one sees the other's cursor", typing],
  ["undo only removes what the person wrote, also offline", undo],
  ["two editors in the same room, each with its own field", fields],
  ["a read-only person follows along, and nothing they do gets out", reader],
  ["an event reaches the other screens, or only the person it is for", nudge],
  ["two tabs offline: one closes, the other reloads and takes it all", offline],
  ["whoever signs out leaves nothing in the browser, in any tab", signOut],
  ["an old app says that it must be updated, and stops trying", outdated],
  ["with the browser database down, the doc opens and says so", noDatabase],
  ["an old editor does not delete a block it does not know", oldEditor],
  ["a broken list is fixed once, and nobody has to stop typing", brokenList],
  ["a full doc still lets you delete, and keeps what did not fit", fullText],
  ["whoever comes with a name that does not work gets another", strangeName],
  ["an answer streams in, also to someone who arrives midway", stream],
  ["what arrives during an answer waits, and becomes one after it", queue],
  ["the tree shows who is on each page, and who moved", moving],
  ["a new or renamed page shows up on every screen", growing],
  ["whoever comes back online finds the tree as it is now", returning],
]
