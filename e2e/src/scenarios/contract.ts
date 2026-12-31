import {
  answerOf,
  type BlockState,
  type Message,
  snapshotAnswerOf,
  stateOf,
} from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES } from "@netunolabs/relay-contract/calls"
import { echoOf } from "../api/agent.ts"
import { HANDLER } from "../api/routes.ts"
import type { Backstage } from "../backstage.ts"
import { expect, type Step, same } from "../steps.ts"
import { until } from "../watch.ts"
import {
  AsRoom,
  drawn,
  hangUpAt,
  heard,
  said,
  stopped,
  WRITER,
} from "./as-room.ts"
import { overRoute } from "./only.ts"

const codeOf = async (res: Response) =>
  `${res.status} ${((await res.json()) as { code: string }).code}`

async function log(backstage: Backstage, step: Step) {
  const doc = () => new AsRoom(backstage)
  const isKeeper = backstage.mode === "api"
  const answer = async (res: Promise<Response>) => {
    const { status, text } = await res.then(async (r) => ({
      ...{ status: r.status, text: await r.text() },
    }))
    expect(status === 200, `it answered ${status}`)
    return answerOf(text)
  }
  const stored = (last: number) => ({ outcome: "stored", last })

  await step(
    "without the right signature, the API does not answer",
    async () => {
      const room = doc()
      const routes = [["POST", "turn", "{}"] as const]
      const state = ["GET", room.statePath, undefined] as const
      for (const [method, path, body] of isKeeper
        ? [...routes, state]
        : routes) {
        for (const secret of ["other", "x".repeat(43)])
          same(
            await codeOf(await room.call(method, path, body, { secret })),
            "401 unauthenticated",
            `the wrong secret, in ${path}`,
          )
        const url = `${backstage.url}${HANDLER}/${path}`
        const { status } = await fetch(url, { method, body: body ?? null })
        same(status, 401, `without a signature, in ${path}`)
      }
    },
  )

  await step("the malformed and the too large do not get in", async () => {
    const room = doc()
    const large = "x".repeat(MAX_CALL_BYTES.api + 1)
    for (const path of isKeeper ? ["sync", "turn"] : ["turn"]) {
      for (const body of ["", "{", "[]", '{"room":"wiki:acme:1"}'])
        same(
          await codeOf(await room.call("POST", path, body)),
          "400 bad_request",
          `${path}: ${body}`,
        )
      const { status } = await room.call("POST", path, large)
      same(status, 413, `too large, in ${path}`)
    }
    if (!isKeeper) return
    same(await codeOf(await room.sync()), "400 bad_request", "an empty batch")
  })

  await step(
    "each entry goes in only once, and in order",
    overRoute(backstage, async () => {
      const room = doc()
      const [a, b, c] = [said(1, "a"), said(2, "b"), said(3, "c")]
      same(await answer(room.sync(a, b)), stored(2), "the first batch")
      same(await answer(room.sync(a, b)), stored(2), "the same one again")
      same(await answer(room.sync(b, c)), stored(3), "half repeated")
      const gap = { outcome: "gap", last: 3 }
      same(await answer(room.sync(said(5, "e"))), gap, "with a gap")
      const other = said(3, "c", { actor: "user:eve" })
      const diverged = { outcome: "diverged", last: 3 }
      const more = room.sync(other, said(4, "d"))
      same(await answer(more), diverged, "another entry at the same number")
      const seqs = [...(await room.kept()).rows.keys()]
      same(seqs, [1, 2, 3], "what was kept")
    }),
  )

  await step(
    "the same id in two entries does not stop the delivery",
    overRoute(backstage, async () => {
      const conversation = AsRoom.conversation(backstage)
      const first = said(1, "a")
      const second = { ...said(2, "b"), data: first.data }
      same(await answer(conversation.sync(first)), stored(1), "the first")
      same(await answer(conversation.sync(second)), stored(2), "the second")
      same((await conversation.messages()).length, 2, "the messages")
    }),
  )
}

async function cold(backstage: Backstage, step: Step) {
  const ofState = async (room: AsRoom): Promise<BlockState> => {
    const state = stateOf(await (await room.state()).text())
    if (!state) throw new Error("the state does not open the block")
    return state
  }
  const outcome = async (res: Promise<Response>) => {
    const { status, text } = await res.then(async (r) => ({
      ...{ status: r.status, text: await r.text() },
    }))
    return status === 200 ? snapshotAnswerOf(text)?.outcome : status
  }

  await step(
    "a doc comes back from the newest snapshot",
    overRoute(backstage, async () => {
      const doc = new AsRoom(backstage)
      const blank = { last: 0, snapshot: null, entries: [], clients: [] }
      same(await ofState(doc), blank, "one that nobody used")
      const rows = [1, 2, 3, 4].map((n) => said(n, `${n}`, { kind: "update" }))
      const [a, b, ...rest] = rows as [(typeof rows)[0], (typeof rows)[0]]
      a.binds = [7]
      b.binds = [7, 8]
      b.actor = "user:bruno"
      await doc.sync(a, b, ...rest)
      for (const upto of [2, 3, 3, 1])
        same(await outcome(doc.snapshot(upto)), "stored", `the one at ${upto}`)
      same(await outcome(doc.snapshot(5)), 409, "ahead of the log")
      const { last, snapshot, entries, clients } = await ofState(doc)
      same(
        [last, snapshot?.upto, snapshot?.data],
        [4, 3, drawn(3)],
        "the state",
      )
      same(entries, rows.slice(3), "the entries after it")
      const owners = [
        [7, "user:ana"],
        [8, "user:bruno"],
      ]
      same(clients, owners, "the owner of each clientID")
    }),
  )

  await step(
    "a version goes in the list only once",
    overRoute(backstage, async () => {
      const doc = new AsRoom(backstage)
      await doc.sync(said(1, "a"), said(2, "b"), said(3, "c"))
      await doc.snapshot(2)
      for (const upto of [2, 2, 3]) await doc.snapshot(upto, true)
      const { versions, text } = await doc.kept()
      const listed = versions.map((v) => [v.upto, v.at, v.text.default])
      const [two, three] = [said(2, "").at, said(3, "").at]
      const want = [
        [2, two, "text 2"],
        [3, three, "text 3"],
      ]
      same(listed, want, "the versions")
      same(text, { default: "text 3" }, "the text for the search")
    }),
  )

  await step(
    "a conversation comes back with the last messages only",
    overRoute(backstage, async () => {
      const conversation = AsRoom.conversation(backstage)
      const rows = Array.from({ length: 60 }, (_, i) => said(i + 1, `${i + 1}`))
      await conversation.sync(...rows)
      const { last, entries } = await ofState(conversation)
      const ends = [entries.length, entries[0]?.seq, entries.at(-1)?.seq]
      same([last, ...ends], [60, 50, 11, 60], "the fifty")
      const older = await backstage.store.messages(
        conversation.room,
        "chat",
        11,
        3,
      )
      same(
        older.map((m) => m.seq),
        [8, 9, 10],
        "the older ones",
      )
      const large = [61, 62].map((n) => said(n, "x".repeat(1_100_000)))
      await conversation.sync(...large)
      const few = (await ofState(conversation)).entries.map((e) => e.seq)
      same(few, [62], "the ones that fit")
      await conversation.sync(said(63, "x".repeat(2_100_000)))
      const one = (await ofState(conversation)).entries.map((e) => e.seq)
      same(one, [63], "the one that does not fit, but is the newest")
    }),
  )
}

async function turns(backstage: Backstage, step: Step) {
  const { say, ended } = backstage.agents
  const started = () => backstage.agents.started(WRITER)
  const talk = () => AsRoom.conversation(backstage)
  const ask = async (text: string) => heard(await talk().turn(text))

  const newTurn = () => `turn.${crypto.randomUUID()}`

  await step("an agent answers in pieces, and marks each one", async () => {
    const { parts, types, marks } = await ask("good morning 😀 everyone")
    const [part] = parts
    const text = part?.type === "text" ? part.text : ""
    same(text, "You said: good morning 😀 everyone", "the text")
    expect(types.length > 4 && types.at(-1) === "finish", types.join())
    same(marks, types.length, "one before everything, and one after each piece")
  })

  await step("and does what the first word asks", async () => {
    const tool = await ask("/search something")
    const [found] = tool.parts
    const data = { name: "search", state: "done", found: 3 }
    same(found?.type === "data" && found.data, data, "the tool")
    same(tool.parts.length, 2, "the parts")
    const { types } = await ask("/slow")
    same(types.slice(0, 3), ["ping", "ping", "ping"], "the signs of life")
    const { lines } = await ask("/error")
    same(lines.at(-1), { type: "error", code: "model_failed" }, "the error")
    same((await ask("/nothing")).types, ["finish"], "one that says nothing")
    same((await ask("/cut")).types, ["text"], "one that stops midway")
  })

  await step("the same answer is not asked for twice", async () => {
    const [room, turn] = [talk(), newTurn()]
    const before = await started()
    const first = await heard(await room.turn("hi", { turn }))
    const again = await heard(await room.turn("hi", { turn }))
    same(again, first, "the repeated one")
    await room.close(turn)
    const late = await room.turn("hi", { turn })
    same(await codeOf(late), "409 repeated", "one that is already a message")
    same((await started()) - before, 1, "how many times the agent started")
  })

  await step("whoever may not write may not ask either", async () => {
    const [room, turn] = [talk(), newTurn()]
    const denied = async (who: string) => {
      await backstage.access.set(who, room.room, "read")
      const res = await room.turn("hi", { turn })
      same(await codeOf(res), "404 not_found", who)
      await backstage.access.set(who, room.room, "write")
    }
    await denied("user:ana")
    await denied("agent:writer")
    const { types } = await heard(await room.turn("hi", { turn }))
    same(types.at(-1), "finish", "with the permission back")
  })

  await step("the agent gets the whole conversation, in order", async () => {
    const room = talk()
    await room.fill(said(1, "/heard one"), said(2, "/heard two"))
    const seen = async (messages: Message[]) =>
      (await heard(await room.turn("", { messages }))).parts
    const fresh = await room.messages()
    const next = fresh.map((m) => ({ ...m, seq: m.seq + 1 }))
    const seqs = (text: string) => [{ type: "text", text }]
    same(await seen(next), seqs("1,2,3"), "the messages")
    const late = "when the database already has what came after the question"
    same(await seen(fresh.slice(0, 1)), seqs("1"), late)
  })

  await step(
    "it finds every question, also those in the database",
    async () => {
      const room = talk()
      await room.fill(said(1, "one"), said(2, "not for me"), said(3, "two"))
      const [last] = (await room.messages()).slice(-1)
      const late = { ...last, id: "m4", seq: 4 } as Message
      const answers = ["m1", "m3", "m4"]
      const change = { messages: [late], replyTo: "m1", answers }
      const { parts } = await heard(await room.turn("", change))
      const text = echoOf(["one", "two", "two"])
      same(parts, [{ type: "text", text }], "the answer")
    },
  )

  await step("the room knows it was heard before the answer", async () => {
    const soon = AbortSignal.timeout(2_000)
    const res = await talk().turn("/think", {}, soon)
    same(res.status, 200, "the status")
    await res.body?.cancel()
  })

  await step(
    "the connection drops, and the agent goes on from the mark",
    async () => {
      const [room, turn] = [talk(), newTurn()]
      const before = await started()
      await say(WRITER, "one ")
      const after = await hangUpAt(await room.turn("/dictate", { turn }), 2)
      await say(WRITER, "two ")
      same(await ended(WRITER), "", "with nobody listening")
      const rest = room.turn("/dictate", { turn, after })
      await say(WRITER, null)
      const { parts, types } = await heard(await rest)
      same(parts, [{ type: "text", text: "two " }], "what was missing")
      same(types.at(-1), "finish", "the end")
      same(await ended(WRITER), "agent", "who ended it")
      same((await started()) - before, 1, "how many times it started")
    },
  )

  await step("where it cannot go on from, it refuses", async () => {
    const resume = async (text: string, turn: string, after: string) =>
      codeOf(await talk().turn(text, { turn, after }))
    same(await resume("hi", newTurn(), "0"), "409 lost", "one that never was")
    const [room, turn] = [talk(), newTurn()]
    await hangUpAt(await room.turn("/cut", { turn }), 2)
    const over = async () => (await ended(WRITER)) === "agent"
    await until(over, "the end of the agent", { every: 100 })
    same(await resume("/cut", turn, "1"), "409 lost", "one that did not finish")
  })

  await step(
    "the message of the turn stops the agent, either way",
    async () => {
      const isStopped = async () => (await ended(WRITER)) === "room"
      const silence = async (room: AsRoom, turn: string) => {
        await hangUpAt(await room.turn("/silence", { turn }), 2)
        same(await ended(WRITER), "", "after hanging up")
      }
      const [room, turn, other] = [talk(), newTurn(), newTurn()]
      if (backstage.mode === "api") {
        await silence(room, turn)
        await room.sync(said(1, "/silence"), stopped(2, turn))
        await until(isStopped, "the agent stopped by the sync", { every: 100 })
      }
      await silence(room, other)
      await room.tell(other)
      await until(isStopped, "the agent stopped by the request", { every: 100 })
    },
  )

  await step("an agent that breaks says that it broke", async () => {
    const { lines } = await ask("/break")
    same(lines, [{ type: "error", code: "agent_failed" }], "the line")
  })
}

async function faults(backstage: Backstage, step: Step) {
  await step(
    "the API goes down, is slow and loses the answer on request",
    overRoute(backstage, async () => {
      const room = new AsRoom(backstage)
      const last = async () => (await room.kept()).last
      await backstage.faults.set("*", { down: true })
      same((await room.sync(said(1, "a"))).status, 503, "down")
      same(await last(), 0, "it kept nothing")
      await backstage.faults.set("sync", { lost: true })
      // A proxy in front of the API may turn the dropped connection into a 502.
      const lost = await room.sync(said(1, "a")).then(
        ({ status }) => status,
        () => 502,
      )
      same([lost, await last()], [502, 1], "the lost one")
      same((await room.state()).status, 503, "the other routes")
      await backstage.faults.clear()
      await backstage.faults.set("sync", { slowMs: 200 })
      const began = performance.now()
      const again = answerOf(await (await room.sync(said(1, "a"))).text())
      expect(performance.now() - began > 190, "it was not slow")
      same(again, { outcome: "stored", last: 1 }, "the repeated one")
      await backstage.faults.clear()
    }),
  )

  await step(
    "a deleted room does not come back, not even by a delivery",
    overRoute(backstage, async () => {
      const doc = new AsRoom(backstage)
      await doc.sync(said(1, "a"))
      await backstage.erase(doc.room)
      const at = await backstage.store.goneAt(doc.room)
      const gone = { outcome: "gone", at, room: true }
      const late = [doc.sync(said(2, "b")), doc.snapshot(1)]
      for (const res of await Promise.all(late))
        same(await res.json(), gone, "the late delivery")
      same(await codeOf(await doc.state()), "404 not_found", "the state")
      same((await doc.kept()).last, 0, "what was kept")
    }),
  )
}

/** The reference API alone: the scenario talks to it, in place of a room. */
export async function contract(backstage: Backstage, step: Step) {
  await log(backstage, step)
  await cold(backstage, step)
  await turns(backstage, step)
  await faults(backstage, step)
}
