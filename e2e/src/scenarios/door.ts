import { setTimeout as sleep } from "node:timers/promises"
import { type Room, TicketError } from "@netunolabs/relay-client"
import { answerTo, knock } from "../../../packages/cli/src/cloud/smoke/guest.ts"
import { askTicket } from "../api/tickets.ts"
import type { Backstage } from "../backstage.ts"
import { codeOf, expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import { overRoute } from "./only.ts"
import { cool, newRoom, othersIn, Tab } from "./tab.ts"

async function tickets(backstage: Backstage, step: Step) {
  await step("the API says who enters, and why not", async () => {
    const [room, person] = [newRoom(), "user:ana"]
    const session = await backstage.access.signIn(person)
    const refusal = async (change: object) => {
      const ask = { room, person, session, ...change }
      return askTicket(backstage.url, ask).then(
        () => "entered",
        (e) => (e instanceof TicketError ? e.code : String(e)),
      )
    }
    same(await refusal({}), "entered", "someone who may")
    const stranger = { session: crypto.randomUUID() }
    same(await refusal(stranger), "unauthenticated", "without a session")
    const other = { person: "user:bia", room: "/" }
    same(await refusal(other), "conflict", "the tab of someone else")
    same(await refusal({ room: "/" }), "validation", "an invalid room name")
    await backstage.access.set(person, room, null)
    same(await refusal({}), "not_found", "someone who may not")
  })

  await step("each refused knock says why", async () => {
    const [room, person] = [newRoom(), "user:ana"]
    const session = await backstage.access.signIn(person, "Ana Clara")
    const { relayUrl: url } = backstage
    const ticket = async () =>
      (await askTicket(backstage.url, { room, person, session })).ticket
    const once = await ticket()
    same(await knock(url, room, once), null, "the first time")
    const used = ["bad_ticket", "ticket already used"]
    same(await answerTo(url, room, once), used, "the second")
    const other = await answerTo(url, newRoom(), await ticket())
    same(other, ["bad_ticket", "ticket"], "another room")
    const old = { protocol: "realtime.v0" }
    same(await knock(url, room, await ticket(), old), "outdated", "an old app")
    const says = async (frame: object) =>
      knock(url, room, await ticket(), { frame })
    same(await says({ t: "field", field: 7 }), "bad_message", "the malformed")
    const large = { t: "here", state: "x".repeat(5_000) }
    same(await says(large), "too_big", "the too large")
    await backstage.access.set(person, room, "read")
    const event = { t: "event", event: "hi" }
    same(await says(event), "forbidden", "one from a read-only person")
  })

  await step(
    "an expired ticket, or one tampered with, does not enter",
    async () => {
      const { relay, relayUrl: url } = backstage
      const room = newRoom()
      const ticketOf = (name: string, iat = Date.now()) =>
        relay.createTicket({
          ...{ person: `user:${name}`, session: `s-${name}`, name },
          ...{ room, level: "write", iat },
        })
      const invalid = ["bad_ticket", "ticket"]
      // The SDK does not sign an expired one: this expires in 1 s, and the edge counts whole seconds.
      const old = await ticketOf("ana", Date.now() - 59_000)
      await sleep(old.expiresAt + 2_000 - Date.now())
      same(await answerTo(url, room, old.ticket), invalid, "the expired one")
      const [mine, hers] = [await ticketOf("ana"), await ticketOf("bia")]
      const [head, , signature] = mine.ticket.split(".")
      const forged = `${head}.${hers.ticket.split(".")[1]}.${signature}`
      same(await answerTo(url, room, forged), invalid, "the one tampered with")
      same(await knock(url, room, mine.ticket), null, "the untouched one")
    },
  )
}

async function kicks(backstage: Backstage, step: Step) {
  const room = newRoom()
  const [ana, bia, phone] = ["ana", "bia", "ana"].map(
    (name) => new Tab(backstage, name),
  ) as [Tab, Tab, Tab]
  const all = [ana, bia, phone]
  const talks = backstage.mode !== "none"
  try {
    const [mine, hers] = (await Promise.all(
      all.map((tab) => tab.join(room)),
    )) as [Room, Room, Room]
    const heard: unknown[] = []
    hers.onEvent.add((event) => {
      heard.push(event)
    })
    const conversations = talks
      ? await Promise.all(all.map((tab) => tab.open(room)))
      : []
    const texts = (at: number) =>
      conversations[at]
        ?.get()
        .messages.flatMap(({ parts }) =>
          parts.map((p) => (p.type === "text" ? p.text : "")),
        ) ?? []

    await step("a person who becomes read-only comes back alone", async () => {
      await backstage.allow(bia.person, room, "read")
      await until(() => hers.get().status.phase === "readonly", "bia back")
      same(
        bia.phases(room),
        ["live", "offline kicked", "readonly permission"],
        "bia",
      )
      same(ana.drops(room), [], "ana did not leave")
      expect(!hers.broadcast("must not"), "a read-only person sent an event")
      if (!talks) return
      const id = conversations[1]?.post({ text: "must not" })
      const mine = () =>
        conversations[1]?.get().outgoing.map((p) => [p.id, p.state])
      // It only stops being `sending` when the conversation opens again, already read-only.
      const isLeft = () => mine()?.[0]?.[1] === "unsent"
      await until(isLeft, "her message left for later")
      same(mine(), [[id, "unsent"]], "her message")
    })

    await step("the end of a session takes out only its tabs", async () => {
      await backstage.signOut(await phone.login())
      const over = () => phone.phases(room).at(-1) === "closed unauthenticated"
      await until(over, "the phone out")
      same(ana.drops(room), [], "her other tab")
      expect(mine.broadcast("still here"), "the event was not sent")
      await until(() => heard.includes("still here"), "the event")
      if (!talks) return
      conversations[0]?.post({ text: "still here" })
      await until(() => texts(1).includes("still here"), "the message")
    })

    await step(
      "an agent writes for someone, until they lose access",
      async () => {
        const iat = await backstage.access.now()
        const there = backstage.relay.room(room)
        const agent = { actor: "agent:writer", by: "user:ana", iat }
        const face = { ...agent, name: "Writer" }
        const shown = () =>
          othersIn(hers).map((p) => p.connections[0]?.presence.text)
        const says = (text: string) =>
          codeOf(
            talks
              ? there.conversation("chat").post({ ...agent, text })
              : there.showAgent({ ...face, presence: { text } }),
          )
        same(await says("I am the agent"), "entered", "while it may")
        await backstage.allow("user:ana", room, null)
        same(await says("must not"), "revoked", "with the old read")
        const out = () => ana.phases(room).at(-1) === "closed not_found"
        await until(out, "ana out")
        same(texts(0), [], "what she had on the screen")
        same(othersIn(mine), [], "who she still sees")
        const got = [...texts(1), ...shown()]
        expect(!got.includes("must not"), "what it did arrived")
      },
    )

    await step(
      "a room deleted by the API closes, and nobody comes back",
      async () => {
        await backstage.erase(room)
        const out = () => bia.phases(room).at(-1) === "closed not_found"
        await until(out, "bia out")
        const { tickets: asked } = bia
        await new Promise((r) => setTimeout(r, 1_500))
        same(bia.tickets, asked, "the tickets after she is out")
      },
    )
  } finally {
    for (const tab of all) tab.leave()
  }
}

async function everywhere(backstage: Backstage, step: Step) {
  const { relay, relayUrl, access, mode } = backstage
  const rooms = [newRoom(), newRoom()]
  const [first = ""] = rooms
  const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
  const drops = (tab: Tab) => rooms.map((room) => tab.drops(room))
  try {
    const says = mode === "api" ? "is refused" : "reaches them all"
    await step(`a kick that does not name the rooms ${says}`, async () => {
      for (const tab of [ana, bia])
        await Promise.all(rooms.map((room) => tab.join(room)))
      const session = await ana.login()
      const ask = { room: first, person: ana.person, session }
      const { ticket } = await askTicket(backstage.url, ask)
      const kick = relay.kick({ who: [ana.person], at: await access.now() })
      const answer = await codeOf(kick)
      if (mode === "api") {
        same(answer, "disabled", "the answer")
        same(drops(ana), [[], []], "who dropped")
        return "in `api`, the app knows the rooms, and the relay answers `disabled`"
      }
      same(answer, "entered", "the answer")
      const isOut = () => drops(ana).every(({ length }) => length)
      await until(isOut, "ana out of both")
      same(await knock(relayUrl, first, ticket), "kicked", "the old ticket")
      const isBack = (room: string) =>
        ana.enter(room).get().status.phase === "live"
      await until(() => rooms.every(isBack), "ana back, since she still may")
      same(drops(ana), [["offline kicked"], ["offline kicked"]], "why")
      same(drops(bia), [[], []], "bia did not leave")
    })
  } finally {
    ana.leave()
    bia.leave()
  }
}

async function outage(backstage: Backstage, step: Step) {
  await step(
    "with the API down, the room opens, and what the API keeps waits",
    overRoute(backstage, async () => {
      const id = newRoom()
      const ana = new Tab(backstage, "ana")
      await backstage.faults.set("state", { down: true })
      try {
        const room = await ana.join(id)
        const [chat, doc] = [ana.conversation(id), ana.doc(id)]
        await until(() => chat.get().error, "the error of the conversation")
        same(chat.get().error, "unavailable", "the conversation")
        expect(
          !doc.isReady && !doc.own.isEditable,
          "the doc opened without the state",
        )
        same(room.get().status, { phase: "live" }, "the room")
        const post = chat.post({ text: "for when it is back" })
        await backstage.faults.clear()
        const kept = () => chat.get().messages.some((m) => m.id === post)
        await until(kept, "the conversation back by itself", { ms: 15_000 })
        await until(() => doc.own.isEditable, "the doc back", { ms: 15_000 })
        same([ana.tickets, ana.drops(id)], [1, []], "all on one connection")
      } finally {
        await backstage.faults.clear()
        ana.leave()
      }
    }),
  )

  const again = overRoute(backstage, async () => {
    const id = newRoom()
    const [ana, bia] = [new Tab(backstage, "ana"), new Tab(backstage, "bia")]
    try {
      const chat = await ana.open(id)
      const post = chat.post({ text: "kept" })
      const kept = async () =>
        (await backstage.store.messages(id, "chat")).some((m) => m.id === post)
      await until(kept, "the delivery", { every: 100 })
      ana.leave()
      await cool(backstage, id)
      await backstage.faults.set("state", { down: true })
      const again = bia.conversation(id)
      await until(() => again.get().error, "the missing state")
      same(again.get().messages, [], "what it shows")
      await backstage.faults.clear()
      const back = () => again.get().messages.some((m) => m.id === post)
      await until(back, "the message back", { ms: 15_000 })
    } finally {
      await backstage.faults.clear()
      ana.leave()
      bia.leave()
    }
  })
  await step("a cold room asks the API again", again)
}

/** Who enters, who leaves and when, with the real API and relay. */
export async function door(backstage: Backstage, step: Step) {
  await tickets(backstage, step)
  await kicks(backstage, step)
  await everywhere(backstage, step)
  await outage(backstage, step)
}
