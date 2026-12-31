import { setTimeout as sleep } from "node:timers/promises"
import {
  DOC,
  fromBase64,
  isAgent,
  type LogEntry,
  MAX_EDIT_BYTES,
} from "@netunolabs/relay-contract"
import * as Y from "yjs"
import {
  type OpenDoc,
  textOf,
} from "../../../packages/cli/src/cloud/smoke/open-doc.ts"
import { editAsAgent, paragraph } from "../api/edits.ts"
import type { Backstage } from "../backstage.ts"
import { codeOf, expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { cool, newRoom, othersIn, reboot, Tab } from "./tab.ts"

const WRITER = { agent: "agent:writer", name: "Writer", editor: 1 }

/** The doc that the room says it has now. */
const inRoom = async (backstage: Backstage, room: string, field = "default") =>
  (await backstage.relay.room(room).getDoc()).text[field] ?? ""

/** The doc rebuilt only from what the API keeps. */
export async function inApi(
  backstage: Backstage,
  room: string,
  field = "default",
): Promise<string> {
  const { rows, snapshot } = await backstage.store.doc(room)
  const doc = new Y.Doc()
  if (snapshot) Y.applyUpdate(doc, fromBase64(snapshot.data))
  for (const { kind, data } of rows.values())
    if (kind === "update") Y.applyUpdate(doc, fromBase64(data))
  return textOf(doc, field)
}

interface Info {
  blocks: Record<string, { seq: number; pending: number; attempts: number }>
}

/** Where the delivery of the doc stands. */
async function outboxOf({ relay }: Backstage, room: string) {
  const { blocks } = await relay.room(room).ask<Info>("info")
  return blocks[DOC] ?? { seq: 0, pending: 0, attempts: 0 }
}

/** The longest interval between two deliveries, 10 s, with slack. */
const DELIVERY_MS = 40_000

/** Waits for the doc to be delivered. The room says so, and the API confirms last: a full read is slow. */
export async function delivered(
  backstage: Backstage,
  room: string,
  ms = DELIVERY_MS,
) {
  const done = async () => {
    const { seq, pending } = await outboxOf(backstage, room)
    return pending ? 0 : seq
  }
  const seq = await until(done, "everything in the API", { ms, every: 250 })
  const { last } = await backstage.store.doc(room)
  expect(
    last >= seq,
    `the room delivered up to ${seq}, and the API has up to ${last}`,
  )
}

export const alike = (docs: OpenDoc[], ms = 10_000) =>
  until(
    () => new Set(docs.map((d) => d.text)).size === 1,
    "the same doc on every screen",
    { ms },
  )

const editsBy = (
  { rows }: { rows: Map<number, LogEntry> },
  isMine: (e: LogEntry) => boolean,
) => [...rows.values()].filter((e) => e.kind === "update" && isMine(e))

async function together(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  try {
    const [a, b] = await Promise.all([ana.write(room), bia.write(room)])

    await step("two people write together and see the same", async () => {
      for (const [i, letter] of [..."tide ".repeat(20)].entries()) {
        a.type(letter)
        if (i % 5) b.type("sea "[i % 4] ?? "")
        if (i % 10 === 0) await sleep(5)
      }
      await Promise.all([a.saved(), b.saved()])
      await alike([a, b])
      same(a.text.length, 180, "not one character more or less")
      same(await inRoom(backstage, room), a.text, "what the room has")
      same([ana.drops(room), bia.drops(room)], [[], []], "nobody dropped")
    })

    await step(
      "the doc reaches the API, with the author of each edit",
      async () => {
        await delivered(backstage, room)
        same(await inApi(backstage, room), a.text, "the doc from its entries")
        const { rows, clients } = await backstage.store.doc(room)
        const actors = new Set([...rows.values()].map((e) => e.actor))
        same(
          [...actors].sort(),
          ["system:realtime", ana.person, bia.person],
          "who",
        )
        const [one, two] = [a, b].map(({ view }) => view.doc?.clientID ?? 0)
        same(clients.get(one ?? 0), ana.person, "the clientID of ana")
        same(clients.get(two ?? 0), bia.person, "the clientID of bia")
      },
    )

    await step("an agent edits through the API, for someone", async () => {
      const ask = {
        ...{ ...WRITER, room, by: ana.person, op: crypto.randomUUID() },
        change: (body: Y.XmlFragment) =>
          body.insert(0, [paragraph("Title from the agent")]),
      }
      const first = await editAsAgent(backstage, ask)
      await Promise.all([a, b].map((d) => d.sees("Title from the agent\n")))
      const seen = await until(
        () => othersIn(bia.enter(room)).find(({ id }) => isAgent(id)),
        "the agent among the people",
      )
      same([seen.name, seen.by], ["Writer", ana.person], "in the presence")
      const again = await editAsAgent(backstage, ask)
      same(again, { seq: first.seq, repeated: true }, "the same request, again")
      same(a.text.split("Title from the agent").length, 2, "only once")
      await delivered(backstage, room)
      const kept = await backstage.store.doc(room)
      const written = editsBy(kept, (e) => e.actor === WRITER.agent)
      same(written.length, 1, "the entries of the agent")
      same(written[0]?.by, ana.person, "the person it acts for")
    })

    await step(
      "a cold room comes back from the API with the same doc",
      async () => {
        const { text } = a
        ana.leave()
        bia.leave()
        await cool(backstage, room)
        const [again, carla] = [
          new Tab(backstage, "ana"),
          new Tab(backstage, "carla"),
        ]
        try {
          const docs = [await again.write(room), await carla.write(room)]
          for (const doc of docs) same(doc.text, text, "the doc")
          docs[1]?.type(" and more")
          await docs[0]?.sees(" and more")
          same(
            docs.map((d) => d.unmerged),
            [[], []],
            "no unmerged text",
          )
        } finally {
          again.leave()
          carla.leave()
        }
      },
    )
  } finally {
    ana.leave()
    bia.leave()
  }
}

async function fields(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const open = async (tab: Tab) => {
    const [body, notes] = await Promise.all([
      tab.write(room),
      tab.write(room, { field: "notes" }),
    ])
    return { body, notes }
  }
  try {
    const [a, b] = await Promise.all([open(ana), open(bia)])
    const want = { body: "in the body, both", notes: "in the notes, both" }

    await step("two fields of the same doc do not mix", async () => {
      a.body.type("in the body")
      b.notes.type("in the notes")
      await Promise.all([
        b.body.sees("in the body"),
        a.notes.sees("in the notes"),
      ])
      a.notes.type(", both")
      b.body.type(", both")
      for (const { body, notes } of [a, b]) {
        await Promise.all([body.saved(), notes.saved()])
        await until(() => body.text === want.body, want.body)
        await until(() => notes.text === want.notes, want.notes)
      }
      const { text } = await backstage.relay.room(room).getDoc()
      same([text.default, text.notes], [want.body, want.notes], "in the room")
    })

    await step(
      "an agent writes in one of them, and the other stays as it is",
      async () => {
        const change = (body: Y.XmlFragment) =>
          body.push([paragraph("from the agent")])
        const ask = { ...WRITER, room, by: ana.person, change }
        await editAsAgent(backstage, { ...ask, field: "notes" })
        await b.notes.sees("\nfrom the agent")
        same(b.body.text, want.body, "the body")
      },
    )

    await step("a cold room comes back with both", async () => {
      ana.leave()
      bia.leave()
      await cool(backstage, room)
      const carla = new Tab(backstage, "carla")
      try {
        const { body, notes } = await open(carla)
        same(body.text, want.body, "the body")
        same(notes.text, `${want.notes}\nfrom the agent`, "the notes")
      } finally {
        carla.leave()
      }
    })
  } finally {
    ana.leave()
    bia.leave()
  }
}

async function allowed(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, leo] = [new Tab(backstage, "ana"), new Tab(backstage, "leo")]
  await backstage.access.set(leo.person, room, "read")
  try {
    const [a, l] = await Promise.all([ana.write(room), leo.write(room)])
    await step(
      "a read-only person follows, and nothing of theirs gets out",
      async () => {
        await l.is("readonly")
        expect(!l.own.isEditable, "the editor is unlocked")
        a.type("from ana")
        await l.sees("from ana")
        l.type(" MUST NOT")
        a.type(", and more")
        await a.saved()
        await l.sees("and more")
        same(await inRoom(backstage, room), "from ana, and more", "the room")
        same(leo.drops(room), [], "their connection")
      },
    )

    await step("with the permission, they write without a reload", async () => {
      await backstage.allow(leo.person, room, "write")
      await l.is("live")
      await until(() => l.own.isEditable, "the unlocked editor")
      l.type(", now leo")
      await a.sees("now leo")
      expect(!a.text.includes("MUST NOT"), "what they did while locked got in")
    })

    await step(
      "a kicked person leaves, and keeps the text not sent",
      async () => {
        await backstage.faults.set("ticket", { down: true })
        await reboot(backstage, room)
        await l.is("offline")
        l.type(" no network")
        await backstage.allow(leo.person, room, null)
        await backstage.faults.clear()
        await l.is("closed")
        same(l.phases.at(-1), "closed not_found", "the reason")
        same(l.view.doc, null, "the doc is off the screen")
        const [left] = l.unmerged
        same(
          [left?.why, left?.text],
          ["access", "no network"],
          "the unmerged text",
        )
        await a.is("live")
        a.type("!")
        await a.saved()
        expect(!a.text.includes("no network"), "their text got in")
      },
    )
  } finally {
    await backstage.faults.clear()
    ana.leave()
    leo.leave()
  }
}

async function refused(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const fill = (by: string, count: number) =>
    codeOf(
      editAsAgent(backstage, {
        ...{ ...WRITER, room, by },
        change: (body) => body.push([paragraph("a".repeat(count))]),
      }),
    )
  try {
    const [a, b] = await Promise.all([ana.write(room), bia.write(room)])
    const isRefused = async (why: string, text: string) => {
      const { key } = a.view
      const count = a.unmerged.length
      a.type(text)
      await until(() => a.unmerged.length > count, "the unmerged text")
      const left = a.unmerged.at(-1)
      same(
        [left?.why, left?.text.length],
        [why, text.length],
        "the unmerged text",
      )
      same(left?.field, "default", "its field")
      await until(
        () => a.view.key && a.view.key !== key,
        "the doc starting over",
      )
      await until(() => a.isReady && a.own.isEditable, "the editor back")
      expect(!a.text.includes(text), "the refused text stayed on the page")
      const falls = [ana.drops(room), bia.drops(room), ana.tickets]
      same(falls, [[], [], 1], "the connection stayed open")
    }

    await step("an edit that is too large becomes unmerged text", async () => {
      a.type("plain")
      await b.sees("plain")
      // Bia may see it before ana knows it went in: still pending, it would be unmerged too.
      await a.saved()
      await isRefused("too_big", "z".repeat(MAX_EDIT_BYTES + 1))
      b.type(", by bia")
      await a.sees("by bia")
    })

    await step("one that does not fit in the doc, too", async () => {
      same(await fill("user:carla", 1_450_000), "entered", "the first half")
      same(await fill("user:davi", 1_450_000), "entered", "almost full")
      await until(() => b.text.length > 2_900_000, "the doc on bia's screen")
      await isRefused("full", "x".repeat(150_000))
      a.type("still fits")
      await b.sees("still fits")
    })

    await step("a full doc says so, and deleting unblocks it", async () => {
      same(await fill("user:eva", 85_000), "entered", "up to the limit")
      const full = (d: OpenDoc) => d.view.blocked === "full"
      await until(() => full(a) && full(b), "the notice")
      same(await fill("user:eva", 50_000), "full", "the agent")
      same([a.unmerged.length, b.unmerged.length], [2, 0], "the unmerged text")
      // There is no IndexedDB here: with unmerged text only in the tab, it never says it saved.
      same(await a.discardAll(), ["too_big", "full"], "why it did not go in")
      a.erase(85_000)
      await a.saved()
      await until(() => !a.view.blocked && !b.view.blocked, "the notice gone")
      await alike([a, b])
    })

    await step(
      "a cold room comes back from the snapshot, with nothing lost",
      async () => {
        const { text } = b
        const drawn = async () => (await backstage.store.doc(room)).snapshot
        const patience = { ms: DELIVERY_MS, every: 500 }
        await until(drawn, "the snapshot in the API", patience)
        ana.leave()
        bia.leave()
        await cool(backstage, room)
        const carla = new Tab(backstage, "carla")
        try {
          const doc = await carla.write(room)
          expect(doc.text === text, "the doc came back different")
        } finally {
          carla.leave()
        }
        return `${Math.round(text.length / 1e5) / 10} MB`
      },
    )
  } finally {
    ana.leave()
    bia.leave()
  }
}

async function outage(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  try {
    const [a, b] = await Promise.all([ana.write(room), bia.write(room)])
    await step("with the API down, the doc goes on", async () => {
      await backstage.faults.set("*", { down: true })
      const { last } = await backstage.store.doc(room)
      a.type("meanwhile ")
      await b.sees("meanwhile")
      await a.saved()
      if (backstage.mode === "embedded") {
        await delivered(backstage, room)
        same([ana.drops(room), bia.drops(room)], [[], []], "nobody dropped")
        return "and the relay still keeps it"
      }
      const isTried = async () => (await outboxOf(backstage, room)).attempts
      const patience = { ms: DELIVERY_MS, every: 250 }
      await until(isTried, "a delivery refused by the API", patience)
      same([ana.drops(room), bia.drops(room)], [[], []], "nobody dropped")
      const now = await backstage.store.doc(room)
      same(now.last, last, "the API got nothing")
    })

    await step(
      "a dropped person waits, writing, and comes back with it all",
      async () => {
        await reboot(backstage, room)
        await Promise.all([a.is("offline"), b.is("offline")])
        a.type("from ana ")
        b.type("from bia ")
        same(
          a.view.save,
          "unsaved",
          "without a copy, the screen shows the risk",
        )
        await backstage.faults.clear()
        await Promise.all([a.saved(), b.saved()])
        await alike([a, b])
        for (const text of ["meanwhile", "from ana", "from bia"])
          same(a.text.split(text).length, 2, text)
      },
    )

    await step("and the API gets what was missing, in order", async () => {
      await delivered(backstage, room)
      same(await inApi(backstage, room), a.text, "the doc from its entries")
      const { rows, snapshot } = await backstage.store.doc(room)
      const seqs = [...rows.keys()]
      const [first = 1] = seqs
      same(
        seqs,
        seqs.map((_, i) => first + i),
        "without a gap",
      )
      const drawn = snapshot?.upto ?? 0
      expect(first === 1 || first === drawn + 1, "the beginning is missing")
    })
  } finally {
    await backstage.faults.clear()
    ana.leave()
    bia.leave()
  }
}

/** A character without one of its neighbors: its place depends on the order in which it is read. */
function odd(body: Y.XmlFragment, letter: string, side: string) {
  const { doc } = body
  const block = body.get(0)
  const text = block instanceof Y.XmlElement ? block.get(0) : null
  if (!doc || !(text instanceof Y.XmlText)) throw new Error("there is no text")
  text.insert(1, letter)
  const last = doc.store.clients.get(doc.clientID)?.at(-1)
  Object.assign(last ?? {}, { [side]: null })
}

async function healed(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const write = (by: number, work: (body: Y.XmlFragment) => void) => {
    const change = (body: Y.XmlFragment) => {
      const { doc } = body
      if (!doc) throw new Error("there is no Yjs document")
      doc.clientID = by
      // The SDK reads the change when the transaction ends: whatever we damage must come before.
      doc.transact(() => work(body))
    }
    return editAsAgent(backstage, { ...WRITER, room, by: ana.person, change })
  }
  try {
    const [a, b] = await Promise.all([ana.write(room), bia.write(room)])
    await step("a tab with the doc in another order starts over", async () => {
      const { key } = a.view
      // The order also depends on the numbers of whoever wrote.
      await write(100, (body) => body.insert(0, [paragraph("ab")]))
      await write(200, (body) => odd(body, "z", "rightOrigin"))
      await write(201, (body) => odd(body, "y", "origin"))
      await Promise.all([a.sees("aybz"), b.sees("aybz")])
      // With all this outside the local snapshot, the room takes another on delivery, and sends the sum.
      const long = paragraph("c".repeat(1_000_000))
      await write(300, (body) => body.push([long]))
      await Promise.all([a, b].map((d) => d.sees("azyb", DELIVERY_MS)))
      expect(a.view.key !== key, "the tab of ana did not start over")
      expect(
        (await inRoom(backstage, room)).includes("azyb"),
        "the room is different",
      )
      await until(() => a.own.isEditable, "the editor back")
      a.type(" and more")
      await b.sees(" and more")
      await Promise.all([a.saved(), b.saved()])
      const left = [a, b].map((d) => d.unmerged.length)
      const drops = [ana, bia].map((tab) => tab.drops(room))
      same(
        [left, drops],
        [
          [0, 0],
          [[], []],
        ],
        "nothing unmerged, and no drops",
      )
    })
  } finally {
    ana.leave()
    bia.leave()
  }
}

/** The doc of a room with the real client, relay and API. */
export async function doc(backstage: Backstage, step: Step) {
  await together(backstage, step)
  await fields(backstage, step)
  await allowed(backstage, step)
  await refused(backstage, step)
  await outage(backstage, step)
  await healed(backstage, step)
}
