import { toBase64 } from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES } from "@netunolabs/relay-contract/calls"
import { describe, expect, test, vi } from "vitest"
import {
  type BlockState,
  messageOf,
  type SnapshotCall,
  type SyncAnswer,
  type TurnRequest,
} from "../src/index.ts"
import { ROOM } from "./fake-relay.ts"
import {
  answerOf,
  app,
  asRoom,
  batch,
  line,
  relay,
  type Sent,
  statePath,
} from "./peer.ts"

const refused = (status: number, code: string) => [status, { code }]
const STATE: BlockState = {
  ...{ last: 1, snapshot: null, entries: [line(1)] },
  clients: [[7, "user:ana"]],
}
const SNAPSHOT: SnapshotCall = {
  ...{ room: ROOM, upto: 3, data: "AAA=", editor: 1 },
  ...{ text: { body: "hello" }, version: true },
}
const TURN: TurnRequest = {
  ...{ room: ROOM, conversation: "chat", turn: "t1", agent: "agent:writer" },
  ...{ by: "user:ana", replyTo: "m1" },
  messages: [
    {
      ...{ id: "m1", seq: 1, actor: "user:ana", by: null, at: 1 },
      ...{ parts: [], status: "done" },
    },
  ],
}

describe("the state of a block", () => {
  test("goes as the app returns it, for the room and the block asked for", async () => {
    const state = vi.fn(() => STATE)
    const handle = relay.handler(app({ state }))
    for (const block of ["doc", "conversation:chat"]) {
      const res = handle(await asRoom(statePath(block)))
      expect(await answerOf(res)).toEqual([200, STATE])
      expect(state).toHaveBeenLastCalledWith({ room: ROOM, block })
    }
  })

  test("that does not exist is a 404 with the code", async () => {
    const handle = relay.handler(app())
    const res = handle(await asRoom(statePath("doc")))
    expect(await answerOf(res)).toEqual(refused(404, "not_found"))
  })

  test("in an app that has only agents, never means that it was deleted", async () => {
    const handle = relay.handler({ turn: () => ({ code: "busy" }) })
    const state = handle(await asRoom(statePath("doc")))
    expect(await answerOf(state)).toEqual(refused(409, "disabled"))
  })

  test("without a block or a room, does not even reach the app", async () => {
    const state = vi.fn(() => STATE)
    const handle = relay.handler(app({ state }))
    for (const path of [
      ...[statePath(null), statePath("title"), statePath("conversation:a b")],
      ...[statePath("doc", "a b"), "rooms/%E0%A4%A/state?block=doc"],
    ]) {
      const res = handle(await asRoom(path))
      expect(await answerOf(res)).toEqual(refused(400, "bad_request"))
    }
    expect(state).not.toHaveBeenCalled()
  })
})

describe("a batch", () => {
  test("arrives checked, and the app's answer goes back with 200", async () => {
    const answers: SyncAnswer[] = [
      { outcome: "stored", last: 2 },
      { outcome: "gap", last: 0 },
      { outcome: "diverged", last: 9 },
      { outcome: "gone", at: Date.now(), room: true },
    ]
    const sent = batch(line(1), line(2))
    for (const answer of answers) {
      const sync = vi.fn(async () => answer)
      const handle = relay.handler(app({ sync }))
      const body = JSON.stringify(sent)
      const res = handle(await asRoom("sync", { body }))
      expect(await answerOf(res)).toEqual([200, answer])
      expect(sync).toHaveBeenCalledExactlyOnceWith(sent)
    }
  })

  test("that is invalid does not reach the app", async () => {
    const sync = vi.fn()
    const handle = relay.handler(app({ sync }))
    const holed = batch(line(1), line(3))
    const nowhere = { ...batch(line(1)), block: "title" }
    const all = ["", "{", "[]", "null", "7", "{}"]
    for (const body of [
      ...all,
      ...[holed, batch(), nowhere].map((b) => JSON.stringify(b)),
    ]) {
      const res = handle(await asRoom("sync", { body }))
      expect(await answerOf(res)).toEqual(refused(400, "bad_request"))
    }
    expect(sync).not.toHaveBeenCalled()
  })

  test("with the app down, sends the error up to whoever mounted the handler", async () => {
    const sync = () => Promise.reject(new Error("the database went down"))
    const handle = relay.handler(app({ sync }))
    const body = JSON.stringify(batch(line(1)))
    const res = handle(await asRoom("sync", { body }))
    await expect(res).rejects.toThrow("the database went down")
  })
})

describe("a snapshot", () => {
  const body = JSON.stringify(SNAPSHOT)

  test("arrives checked, with the text of each field", async () => {
    const snapshot = vi.fn(() => ({ outcome: "stored" }) as const)
    const handle = relay.handler(app({ snapshot }))
    const res = handle(await asRoom("snapshot", { body }))
    expect(await answerOf(res)).toEqual([200, { outcome: "stored" }])
    expect(snapshot).toHaveBeenCalledExactlyOnceWith(SNAPSHOT)
  })

  test("that cannot be kept yet comes back later", async () => {
    const handle = relay.handler(app({ snapshot: () => null }))
    const res = handle(await asRoom("snapshot", { body }))
    expect(await answerOf(res)).toEqual(refused(409, "gap"))
  })

  test("that is invalid, or that nothing handles, is refused", async () => {
    const handle = relay.handler(app({ snapshot: () => null }))
    const flat = JSON.stringify({ ...SNAPSHOT, text: "hello" })
    const bad = handle(await asRoom("snapshot", { body: flat }))
    expect(await answerOf(bad)).toEqual(refused(400, "bad_request"))
    const none = relay.handler(app())(await asRoom("snapshot", { body }))
    expect(await answerOf(none)).toEqual(refused(404, "not_found"))
  })
})

describe("the door of the handler", () => {
  const body = JSON.stringify(batch(line(1)))
  const isIn = async (request: Request) =>
    answerOf(relay.handler(app())(request))
  const UNSIGNED = refused(401, "unauthenticated")
  const signedWith = (v: string) => ({ "x-realtime-signature": v })

  test("every route works under any path prefix, or under none", async () => {
    const snapshot = vi.fn(() => ({ outcome: "stored" }) as const)
    const state = vi.fn(() => STATE)
    const turn = () => ({ code: "occupied" })
    const handle = relay.handler(app({ snapshot, state, turn }))
    const prefixes = ["", "/api/realtime", "/rooms", "/sync", "/rooms/a"]
    for (const prefix of prefixes) {
      const said = [
        await asRoom("sync", { body, prefix }),
        await asRoom("snapshot", { body: JSON.stringify(SNAPSHOT), prefix }),
        await asRoom("turn", { body: JSON.stringify(TURN), prefix }),
        await asRoom(statePath("doc"), { prefix }),
      ].map(async (request) => (await handle(request)).status)
      expect(await Promise.all(said), prefix).toEqual([200, 200, 409, 200])
      expect(state).toHaveBeenLastCalledWith({ room: ROOM, block: "doc" })
    }
    expect(snapshot).toHaveBeenCalledTimes(prefixes.length)
  })

  test("a room with the name of a route is still a room", async () => {
    const state = vi.fn(() => STATE)
    const handle = relay.handler(app({ state }))
    for (const room of ["sync", "state", "rooms", "turn"]) {
      await handle(await asRoom(statePath("doc", room)))
      expect(state).toHaveBeenLastCalledWith({ room, block: "doc" })
    }
  })

  test("a relay of another version is told that the version is the problem", async () => {
    for (const version of ["realtime.v2", ""]) {
      const headers = { "x-realtime-protocol": version }
      expect(await isIn(await asRoom("sync", { body, headers }))).toEqual(
        refused(426, "unsupported"),
      )
    }
  })

  test("without the right signature, nobody gets in", async () => {
    const bare = new Request("https://api.test/internal/relay/sync", {
      ...{ method: "POST", body },
    })
    expect(await isIn(bare)).toEqual(UNSIGNED)
    const old = String(Date.now() - 61_000)
    const wrong: Sent[] = [
      ...[{ secret: "other" }, { sent: body.replace("ana", "eva") }],
      ...["", "%%%", "AAAA"].map((v) => ({ headers: signedWith(v) })),
      ...[{ headers: { "x-realtime-time": old } }],
      ...[{ headers: { "x-realtime-id": "other" } }],
    ]
    for (const change of wrong)
      expect(await isIn(await asRoom("sync", { body, ...change }))).toEqual(
        UNSIGNED,
      )
  })

  test("a request signed for another path does not work", async () => {
    const { headers } = await asRoom("snapshot", { body })
    const url = "https://api.test/internal/relay/sync"
    const moved = new Request(url, { method: "POST", headers, body })
    expect(await isIn(moved)).toEqual(UNSIGNED)
  })

  test("a body that is too large stops at the door", async () => {
    const large = "x".repeat(MAX_CALL_BYTES.api + 1)
    const request = await asRoom("sync", { body: large })
    expect(await isIn(request)).toEqual(refused(413, "too_big"))
  })

  test("the path and the method are those of the contract", async () => {
    for (const path of [
      ...["", "nothing", "sync/x", "rooms/a/b/state", "rooms/state", "state"],
      ...["async", "sync/", "rooms/a/states", "rooms//state"],
    ])
      expect(await isIn(await asRoom(path, { body })), path).toEqual(
        refused(404, "not_found"),
      )
    const wrong = refused(405, "bad_method")
    expect(await isIn(await asRoom("sync"))).toEqual(wrong)
    expect(await isIn(await asRoom(statePath("doc"), { body }))).toEqual(wrong)
  })
})

test("a conversation entry holds its message, and any other entry holds none", () => {
  const saved = { id: "m1", parts: [], status: "done" }
  const data = toBase64(new TextEncoder().encode(JSON.stringify(saved)))
  const { seq, actor, by, at } = line(4)
  const said = { ...line(4), kind: "message", data }
  expect(messageOf(said)).toEqual({ ...saved, seq, actor, by, at })
  expect(messageOf(line(4))).toBeNull()
})
