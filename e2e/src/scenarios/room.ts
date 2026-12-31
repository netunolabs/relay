import type { Person, Room } from "@netunolabs/relay-client"
import { Denied } from "../api/access.ts"
import { hideAgent, showAgent } from "../api/presence.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { onBlocks } from "./only.ts"
import { newRoom, othersIn, reboot, Tab } from "./tab.ts"

const names = (people: readonly { name: string }[]) =>
  people.map((p) => p.name).sort()

/** What a person publishes, in their only tab. */
const presenceOf = (person?: Person) => person?.connections[0]?.presence
const seenBy = (room: Room, name: string) =>
  presenceOf(othersIn(room).find((p) => p.name === name))

async function presence(backstage: Backstage, step: Step) {
  const id = newRoom()
  const talks = backstage.mode !== "none"
  const [ana, bia, leo] = ["ana", "bia", "leo"].map(
    (name) => new Tab(backstage, name),
  ) as [Tab, Tab, Tab]
  await backstage.access.set(leo.person, id, "read")
  try {
    const [a, b, l] = await Promise.all([
      ana.join(id, { status: "online" }),
      bia.join(id),
      leo.join(id),
    ])

    await step(
      "everyone publishes what they want, read-only people too",
      async () => {
        const at = { block: "b7", range: [3, 9], filter: { tags: ["x"] } }
        a.share(at)
        l.share({ status: "away" })
        await until(() => seenBy(b, "ana")?.block, "the new block of ana")
        same(seenBy(b, "ana"), { status: "online", ...at }, "ana")
        await until(() => seenBy(b, "leo")?.status, "the status of leo")
        same(l.get().status, { phase: "readonly", reason: "permission" }, "leo")
        const large = "x".repeat(5_000)
        same(a.share({ large }), false, "what is over the limit")
        same(names(b.get().people), ["ana", "bia", "leo"], "who is here")
        same(
          [ana, bia, leo].flatMap((t) => t.drops(id)),
          [],
          "nobody dropped",
        )
      },
    )

    const whole = onBlocks(backstage, async () => {
      const [doc, notes, chat, help] = await Promise.all([
        ana.write(id),
        ana.write(id, { field: "notes" }),
        ana.open(id, "chat"),
        ana.open(id, "help"),
      ])
      doc.type("text")
      notes.type("note")
      const sent = [chat, help].map((f) => f.post({ text: f.id }))
      await Promise.all([doc.saved(), notes.saved()])
      const got = () =>
        [chat, help].every((f, i) =>
          f.get().messages.some((m) => m.id === sent[i]),
        )
      await until(got, "both messages")
      same(
        [ana.tickets, ana.phases(id)],
        [1, ["live"]],
        "the connections of ana",
      )
    })
    await step("one ticket gives a tab everything in the room", whole)

    await step(
      "whoever types shows up, and whoever leaves is gone from everything",
      async () => {
        // Typing is presence: it works even where the conversation does not open.
        const [chat, help] = talks
          ? [await bia.open(id), await bia.open(id, "help")]
          : [bia.conversation(id), bia.conversation(id, "help")]
        ana.conversation(id).setTyping(true)
        await until(() => chat.get().typing.length, "ana typing")
        same(names(chat.get().typing), ["ana"], "who is typing")
        same(help.get().typing, [], "in the other conversation")
        const twin = new Tab(backstage, "ana")
        await twin.join(id)
        const hers = () => b.get().people.find((p) => p.id === ana.person)
        await until(() => hers()?.connections.length === 2, "ana's other tab")
        twin.leave()
        ana.leave()
        await until(() => !hers(), "ana gone")
        same(chat.get().typing, [], "nobody is typing")
      },
    )

    await step(
      "the end of the session closes the room and everything in it",
      async () => {
        const again = new Tab(backstage, "ana")
        const room = await again.join(id)
        const doc = talks ? await again.write(id) : null
        if (talks) await again.open(id)
        await backstage.signOut(await again.login())
        const over = { phase: "closed", reason: "unauthenticated" }
        const out = () =>
          [room.get(), doc?.view].every(
            (view) => !view || view.status.phase === "closed",
          )
        await until(out, "the closed room")
        same(room.get().status, over, "why")
        if (doc) same(doc.view.status, over, "the doc")
        same(b.get().status.phase, "live", "bia is still in")
        again.leave()
      },
    )
  } finally {
    for (const tab of [ana, bia, leo]) tab.leave()
  }
}

async function events(backstage: Backstage, step: Step) {
  const id = newRoom()
  const tabs = ["ana", "bia", "leo"].map((name) => new Tab(backstage, name))
  const [, bia, leo] = tabs as [Tab, Tab, Tab]
  await backstage.access.set(leo.person, id, "read")
  const heard: string[] = []
  const take = async (count: number) => {
    await until(() => heard.length >= count, `${count} events`)
    return heard.splice(0).sort()
  }
  try {
    const rooms = tabs.map((tab) => {
      const room = tab.enter(id)
      const hears = (what: string) => {
        heard.push(`${tab.name} ${what}`)
      }
      room.onEnter.add(() => hears("entered"))
      room.onEvent.add((event, { from, isServer }) =>
        hears(`heard ${event} from ${isServer ? "api" : from?.name}`),
      )
      return room
    })
    const [a, , l] = rooms as [Room, Room, Room]

    await step(
      "on entering, each screen knows that it must read again",
      async () => {
        same(
          await take(3),
          ["ana entered", "bia entered", "leo entered"],
          "all of them",
        )
        const all = () => rooms.every((r) => r.get().people.length === 3)
        await until(all, "all of them seeing each other")
      },
    )

    await step("a screen sends an event to the rest, or to some", async () => {
      expect(a.broadcast("hi"), "the event was not sent")
      same(
        await take(2),
        ["bia heard hi from ana", "leo heard hi from ana"],
        "the one for all",
      )
      expect(
        a.broadcast("only bia", { to: [bia.person] }),
        "the one for bia was not sent",
      )
      expect(!l.broadcast("must not"), "a read-only person sent an event")
      expect(!a.broadcast("x".repeat(9_000)), "the one too large was sent")
      expect(a.broadcast("end"), "the last one was not sent")
      same(
        await take(3),
        ["bia heard end from ana", "bia heard only bia from ana"].concat(
          "leo heard end from ana",
        ),
        "what arrived",
      )
    })

    await step(
      "the API sends an event, and nobody hears it twice",
      async () => {
        const { relay } = backstage
        const there = relay.room(id)
        await relay.room(newRoom()).broadcast("empty room")
        await there.broadcast("changed")
        const all = ["ana", "bia", "leo"].map(
          (n) => `${n} heard changed from api`,
        )
        same(await take(3), all, "the one for all")
        const to = [leo.person, leo.person, `session:${await leo.login()}`]
        await there.broadcast("only leo", { to })
        await there.broadcast("end")
        const last = ["ana", "bia", "leo"].map((n) => `${n} heard end from api`)
        const want = [...last, "leo heard only leo from api"]
        same(await take(4), want, "the one for leo, and the last")
      },
    )

    await step(
      "after a drop, each screen knows that it missed something",
      async () => {
        await reboot(backstage, id)
        same(
          await take(3),
          ["ana entered", "bia entered", "leo entered"],
          "all back",
        )
        same(tabs.flatMap((t) => t.drops(id)).length, 3, "one drop each")
      },
    )
  } finally {
    for (const tab of tabs) tab.leave()
  }
}

async function agents(backstage: Backstage, step: Step) {
  const id = newRoom()
  const [ana, leo] = [new Tab(backstage, "ana"), new Tab(backstage, "leo")]
  await backstage.access.set(leo.person, id, "read")
  const agent = {
    ...{ room: id, agent: "agent:writer", name: "Writer" },
    ...{ by: ana.person, ttlMs: 600_000 },
  }
  const there = backstage.relay.room(id)
  const active = async () => names(await there.getPeople())
  try {
    await step("with nobody in, the API sees an empty room", async () => {
      same(await there.getPeople(), [], "who is in")
    })
    const [a, l] = [await ana.join(id), await leo.join(id)]
    const seen = (room: Room) =>
      othersIn(room).find((p) => p.id === agent.agent)

    await step(
      "an agent appears in the room without a connection",
      async () => {
        const chat =
          backstage.mode === "none" ? leo.conversation(id) : await leo.open(id)
        await showAgent(backstage, {
          ...agent,
          presence: { step: 1 },
          typing: "chat",
        })
        const { isMe, ...face } = await until(() => seen(a), "the agent")
        const by = ana.person
        const one = {
          ...{ id: face.connections[0]?.id, level: "write" },
          ...{ presence: { step: 1 }, typing: "chat", by },
        }
        const who = { id: agent.agent, name: "Writer", by }
        same(face, { ...who, connections: [one] }, "how it appears")
        await until(() => chat.get().typing.length, "the agent typing")
        same(names(chat.get().typing), ["Writer"], "who is typing")
        const [known] = (await there.getPeople()).filter((p) => p.by)
        same(known, face, "what the API sees")
        same(await active(), ["Writer", "ana", "leo"], "everyone")
        await showAgent(backstage, {
          ...agent,
          presence: { note: "x" },
          typing: null,
        })
        const note = (room: Room) => presenceOf(seen(room))?.note
        await until(() => note(a) && note(l), "the change of the agent")
        same(presenceOf(seen(l)), { step: 1, note: "x" }, "what it shows")
        same(chat.get().typing, [], "nobody is typing")
      },
    )

    await step("the room crashes, and the agent stays the same", async () => {
      const before = seen(a)
      await reboot(backstage, id)
      await until(() => ana.drops(id).length, "the drop")
      await until(() => a.get().status.phase === "live" && seen(a), "ana back")
      same(seen(a), before, "the agent")
    })

    await step("it leaves on time, or as soon as the API asks", async () => {
      await hideAgent(backstage, agent)
      await until(() => !seen(a) && !seen(l), "the agent out")
      await showAgent(backstage, { ...agent, ttlMs: 2_000 })
      await until(() => seen(a), "the agent back")
      same(presenceOf(seen(a)), {}, "what it showed before")
      await until(() => !seen(a), "the agent out on time")
      same(await active(), ["ana", "leo"], "who stayed")
    })

    await step("whoever loses access takes their agent along", async () => {
      await showAgent(backstage, { ...agent, by: leo.person })
      await until(() => seen(a), "the agent")
      same(
        seen(a)?.connections[0]?.level,
        "read",
        "for a read-only person, it is read-only",
      )
      await backstage.allow(leo.person, id, null)
      await until(() => !seen(a), "the agent out")
      const again = await showAgent(backstage, {
        ...agent,
        by: leo.person,
      }).catch((e: unknown) => e)
      expect(again instanceof Denied, "it came back without access")
    })
  } finally {
    for (const tab of [ana, leo]) tab.leave()
  }
}

/** Who is in the room, the agents that the API shows and the events that nobody keeps. */
export async function room(backstage: Backstage, step: Step) {
  await presence(backstage, step)
  await agents(backstage, step)
  await events(backstage, step)
}
