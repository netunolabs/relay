import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  alarmIn,
  DocPeer,
  FIELD,
  limits,
  onSnapshot,
  snapshotIn,
} from "./doc-peer.ts"
import {
  type FakeApi,
  info,
  inside,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

let api: FakeApi
beforeEach(() => {
  api = mockApi()
})
afterEach(() => {
  vi.restoreAllMocks()
})

const QUIET = { compactMs: 0, quietMs: 400 }

describe("the version of a page", () => {
  test("goes out once, when the page stops changing", async () => {
    const name = wiki()
    /** For each version, how old its last edit was when it went out. */
    const quiet: number[] = []
    const calls = onSnapshot(api, name, ({ version, upto }) => {
      const last = api.log(name).find((e) => e.seq === upto)
      if (version) quiet.push(Date.now() - (last?.at ?? Infinity))
    })
    const versions = () => calls.filter((c) => c.version)
    const ana = await DocPeer.join(name)
    await limits(name, QUIET)
    for (let i = 0; i < 8; i++) {
      ana.type("a")
      await wait(100)
    }
    await ana.saved()
    expect(calls.length).toBeGreaterThan(versions().length)
    const { seq } = await info(name)
    const whole = () => versions().filter((c) => c.upto === seq)
    await until(() => whole().length, "version")
    expect(whole()[0]?.text).toEqual({ [FIELD]: "aaaaaaaa" })
    await wait(600)
    expect(whole()).toHaveLength(1)
    ana.type("b")
    await until(() => (versions().at(-1)?.upto ?? 0) > seq, "second version")
    expect(versions().at(-1)?.text).toEqual({ [FIELD]: "aaaaaaaab" })
    // A slow machine makes a pause midway, and a version goes out there too: what counts is the wait.
    expect(Math.min(...quiet)).toBeGreaterThanOrEqual(QUIET.quietMs)
  })

  test("waits for the snapshot to catch up with an edit that has just got in", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const versions = () => calls.filter((c) => c.version)
    const ana = await DocPeer.join(name)
    await limits(name, { ...QUIET, quietMs: 60_000 })
    ana.type("a")
    await until(async () => (await snapshotIn(name)).sent === 3, "sent")
    await limits(name, {})
    ana.type("b")
    await ana.saved()
    await limits(name, { quietMs: 0 })
    await runDurableObjectAlarm(stubOf(name))
    expect(versions()).toEqual([])
    await limits(name, { ...QUIET, quietMs: 0 })
    await runDurableObjectAlarm(stubOf(name))
    await until(() => versions().length, "version")
    expect(versions()[0]?.text).toEqual({ [FIELD]: "ab" })
  })

  test("does not go out for a page where nobody wrote", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const ana = await DocPeer.join(name)
    await limits(name, { ...QUIET, quietMs: 0 })
    ana.here({ cursor: 1 })
    await until(async () => (await snapshotIn(name)).sent === 2, "seed sent")
    await wait(150)
    expect(calls.map((c) => c.version)).toEqual([false])
  })

  test("is not repeated after the room sleeps", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const versions = () => calls.filter((c) => c.version)
    const ana = await DocPeer.join(name)
    await limits(name, { ...QUIET, quietMs: 0 })
    ana.type("a")
    await until(() => versions().length === 1, "version")
    await evictDurableObject(stubOf(name))
    await limits(name, { ...QUIET, quietMs: 0 })
    await runDurableObjectAlarm(stubOf(name))
    expect(versions()).toHaveLength(1)
  })

  test("that the API did not accept is sent again, as a version", async () => {
    const name = wiki()
    let down = true
    const tries: number[] = []
    onSnapshot(api, name, ({ version }) => {
      if (!version) return
      tries.push(Date.now())
      if (down) return new Response("", { status: 503 })
    })
    const ana = await DocPeer.join(name)
    await limits(name, { ...QUIET, quietMs: 0 })
    ana.type("a")
    await until(() => tries.length, "refused")
    await wait(100)
    await runDurableObjectAlarm(stubOf(name))
    down = false
    const { length } = tries
    await until(() => tries.length > length, "again")
    await wait(200)
    expect(tries).toHaveLength(length + 1)
    // A slow machine gets to the next try, but never before its wait: 1 s, 2 s, 4 s.
    for (const [i, at] of tries.slice(1).entries())
      expect(at - (tries[i] ?? 0)).toBeGreaterThan(900 * 2 ** i)
  })

  test("waits ten minutes from the last edit, with the room asleep", async () => {
    const name = wiki()
    const calls = onSnapshot(api, name)
    const ana = await DocPeer.join(name)
    ana.type("a")
    await ana.saved()
    await limits(name, { compactMs: 0 })
    await until(async () => (await snapshotIn(name)).sent === 3, "sent")
    ana.leave()
    const resting = async () => {
      const due = await alarmIn(name)
      return due > 500_000 && due <= 600_000
    }
    await until(resting, "resting")
    await inside(name, (sql) =>
      sql.exec(
        "UPDATE meta SET v = json_set(v, '$.at', json_extract(v, '$.at') - 600000) WHERE k GLOB '*.edited'",
      ),
    )
    await evictDurableObject(stubOf(name))
    await runDurableObjectAlarm(stubOf(name))
    expect(calls.map((c) => c.version)).toEqual([false, true])
  })
})
