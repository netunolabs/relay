import type { Message, ServerRoom } from "@netunolabs/relay-server"
import { DEFAULT_LIMITS } from "../../config.ts"
import type { Live } from "../live.ts"
import {
  Guest,
  grantFor,
  knock,
  officeOf,
  type Target,
  ticketFor,
} from "./guest.ts"
import { landed } from "./landed.ts"
import type { OpenDoc } from "./open-doc.ts"
import { type Answer, askFresh, steady } from "./steady.ts"
import { codeOf, expect, type Step, same } from "./steps.ts"
import { until } from "./watch.ts"

interface Info {
  version: string
  colo: string | null
  blocks: Record<string, { seq: number; acked: number }>
}

/** Cools the room down. Without `DEBUG` only time can do it, and the answer is false. */
async function chill(room: ServerRoom): Promise<boolean> {
  const ask = () => room.ask<{ expired: boolean }>("expire")
  if ((await codeOf(ask())) === "not_found") return false
  await until(async () => (await ask()).expired, "the room going cold")
  return true
}

/** How long the room has to deliver everything, with the deadlines asked of this relay. */
function deliveryMs({ config }: Target): number {
  const { docSyncMs, conversationSyncMs } = {
    ...DEFAULT_LIMITS,
    ...config?.limits,
  }
  return 10_000 + Math.max(docSyncMs, conversationSyncMs)
}

const textOf = ({ parts }: Pick<Message, "parts">): string =>
  parts.map((part) => (part.type === "text" ? part.text : "")).join("")

const DOCS = ["in the body", "in the notes"]
const CHAT = ["hello", "I am the agent"]

const textsOf = (docs: OpenDoc[]) => docs.map((doc) => doc.text)

/** Who refused a request without encryption, or null if it went through. */
export function turnedAway(url: string, answer: Answer): string | null {
  const { status, location } = answer
  if (status === 403) return "the relay refuses"
  // The zone can answer before the Worker: the one of `workers.dev`, or one that forces https.
  return location.startsWith(`${url}/`) ? "the zone redirects to https" : null
}

/** What the door says, in words. */
function described({ version, mode, flaw }: Live, hasRoom: boolean): string {
  const notes = [
    `${version}, in ${mode} mode`,
    flaw && `${flaw} is missing, and only the test rooms open`,
    !hasRoom && "test rooms are closed, and the rest is not checked",
  ]
  return notes.filter(Boolean).join("; ")
}

/** Walks through a test room from start to end, on a live relay. */
export async function walk(target: Target, step: Step) {
  const { url } = target
  const relay = officeOf(target)
  let room = ""
  const guests: Guest[] = []
  const guest = (name: string, level?: "read") => {
    const one = new Guest(name, () => grantFor(target, room, name, level))
    guests.push(one)
    return one
  }
  const remote = () => relay.room(room)
  const chat = () => remote().conversation("chat")
  const info = () => remote().ask<Info>("info")
  const agentSays = (
    text: string,
    iat: number,
    { by = "user:bia", id = crypto.randomUUID() } = {},
  ) => chat().post({ actor: "agent:smoke", by, iat, text, id })

  try {
    await step(
      "the right version answers, at the door and in the rooms",
      async () => {
        const found = await landed(target)
        room = found.room ?? ""
        return described(found.live, !!room)
      },
    )

    if (url.startsWith("https:"))
      await step("nobody enters without encryption", async () => {
        const plain = `${url.replace("https:", "http:")}/healthz`
        let note = ""
        const door = async () => {
          const answer = await askFresh(plain)
          note = turnedAway(url, answer) ?? ""
          return note ? null : `${answer.status}`
        }
        await steady("the refusal without encryption", door, { calm: 0 })
        return note
      })

    if (!room) return

    await step(
      "a ticket that was tampered with, or spent, does not enter",
      async () => {
        const ticket = await ticketFor(target, room, "ana")
        const [head, , signature] = ticket.split(".")
        const other = (await ticketFor(target, room, "bia")).split(".")[1]
        const forged = `${head}.${other}.${signature}`
        same(
          await knock(url, room, forged),
          "bad_ticket",
          "the one tampered with",
        )
        same(await knock(url, room, ticket), null, "the first time")
        same(await knock(url, room, ticket), "bad_ticket", "the second time")
      },
    )

    await step("an old app hears that it must update", async () => {
      const ticket = await ticketFor(target, room, "ana")
      const code = await knock(url, room, ticket, { protocol: "realtime.v0" })
      same(code, "outdated", "the reason")
    })

    await step("a read-only person cannot send anything", async () => {
      const ticket = await ticketFor(target, room, "leo", "read")
      const frame = { t: "event", event: "must not arrive" }
      same(await knock(url, room, ticket, { frame }), "forbidden", "the reason")
    })

    const [ana, bia] = [guest("ana"), guest("bia")]
    const [a, b] = await Promise.all([ana.join(room), bia.join(room)])

    await step("each person sees the other, and where they are", async () => {
      a.share({ at: "smoke" })
      const seen = () =>
        b
          .get()
          .people.some(
            ({ name, connections }) =>
              name === "ana" && connections.some((c) => c.presence.at),
          )
      await until(seen, "the presence")
    })

    await step(
      "an event from a tab, and one from the API, arrive",
      async () => {
        const heard: unknown[] = []
        b.onEvent.add((event) => heard.push(event))
        expect(a.broadcast({ from: "ana" }), "the event was not sent")
        await until(() => heard.length === 1, "the one from ana")
        await remote().broadcast({ from: "api" })
        await until(() => heard.length === 2, "the one from the API")
        same(heard, [{ from: "ana" }, { from: "api" }], "what arrived")
      },
    )

    const open = (one: Guest) =>
      Promise.all([one.write(room), one.write(room, { field: "notes" })])
    const [mine, theirs] = await Promise.all([open(ana), open(bia)])

    await step(
      "two fields reach the other person, each in its place",
      async () => {
        mine[0].type("in the body")
        mine[1].type("in the notes")
        await Promise.all([
          theirs[0].sees("in the body"),
          theirs[1].sees("in the notes"),
        ])
        await Promise.all(mine.map((doc) => doc.saved()))
        same(textsOf(theirs), DOCS, "both")
      },
    )

    const chats = await Promise.all([ana.open(room), bia.open(room)])
    const said = (at: 0 | 1) => chats[at].get().messages.map(textOf)

    await step("a message reaches the other person", async () => {
      chats[0].post({ text: "hello" })
      await until(() => said(1).includes("hello"), "the message")
      await until(() => !chats[0].get().outgoing.length, "its save")
    })

    await step("an agent writes through the API, only once", async () => {
      const [id, at] = [crypto.randomUUID(), Date.now()]
      const first = await agentSays("I am the agent", at, { id })
      const again = await agentSays("I am the agent", at, { id })
      same(again, { ...first, repeated: true }, "the repeated one")
      await until(
        () => said(0).includes("I am the agent"),
        "the agent's message",
      )
      same(said(0), CHAT, "the conversation")
    })

    await step("the room delivers each block to whoever keeps it", async () => {
      let last: Info | undefined
      const done = async () => {
        last = await info()
        const blocks = Object.values(last.blocks)
        const all = blocks.every(({ seq, acked }) => seq > 0 && seq === acked)
        return blocks.length === 2 && all
      }
      const ms = deliveryMs(target)
      await until(done, "the confirmation", { ms, every: 250 })
      const { blocks = {}, colo } = last ?? {}
      const all = Object.entries(blocks).map(([k, { seq }]) => `${k} ${seq}`)
      return `${all.join(", ")}, room in ${colo ?? "?"}`
    })

    await step("what was kept comes back", async () => {
      for (const one of [ana, bia]) one.leave()
      const cold = await chill(remote())
      const kept = await chat().getMessages()
      same(kept.map(textOf), CHAT, "the conversation that was kept")
      const carla = guest("carla")
      same(textsOf(await open(carla)), DOCS, "the fields")
      const { messages } = (await carla.open(room)).get()
      same(messages.map(textOf), CHAT, "the conversation")
      carla.leave()
      return cold
        ? "the room went cold"
        : "the room stays open: only time cools it down"
    })

    const [eva, davi] = [guest("eva"), guest("davi")]
    await Promise.all([eva.join(room), davi.join(room)])

    await step(
      "a kicked person leaves, and an old ticket does not work",
      async () => {
        const spare = await ticketFor(target, room, "davi")
        const at = Date.now()
        await relay.kick({ who: ["user:davi"], rooms: [room], at })
        await until(() => davi.drops(room).length, "the kick")
        same(davi.drops(room), ["offline kicked"], "the reason")
        davi.leave()
        same(await knock(url, room, spare), "kicked", "the old ticket")
        const code = await codeOf(
          agentSays("must not arrive", at, { by: "user:davi" }),
        )
        same(code, "revoked", "the agent of davi")
      },
    )

    await step("a deleted room closes for everyone", async () => {
      const before = eva.drops(room).length
      await remote().delete({ at: Date.now() })
      await until(() => eva.drops(room).length > before, "the close")
      same(eva.drops(room).at(-1), "offline kicked", "the reason")
    })
  } finally {
    for (const one of guests) one.leave()
  }
}
