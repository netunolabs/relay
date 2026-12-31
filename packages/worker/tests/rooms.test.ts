import { describe, expect, test } from "vitest"
import { configOf } from "../src/config.ts"
import type { Env } from "../src/env.ts"
import { modeOf, retentionOf, stubOf, ttlOf } from "../src/rooms.ts"
import { upstreamOf } from "../src/upstream/index.ts"
import { Kept } from "../src/upstream/kept.ts"
import { Remote } from "../src/upstream/remote.ts"
import { env } from "./harness.ts"

/**
 * A namespace that only counts what is asked of it: the local workerd does not know jurisdictions.
 */
function recorder() {
  const asked: unknown[] = []
  const namespace = {
    jurisdiction(name: string) {
      asked.push(["jurisdiction", name])
      return namespace
    },
    getByName(...args: unknown[]) {
      asked.push(args)
      return {}
    },
  }
  return { asked, namespace: namespace as unknown as Env["ARCHIVE"] }
}

type Place = Parameters<typeof upstreamOf>[2]

function askedWith(change: Partial<Env>, from?: Place) {
  const { asked, namespace } = recorder()
  stubOf({ ...env, ...change }, namespace, "wiki:1", from)
  return asked
}

describe("where an object is created", () => {
  test("without saying anything, Cloudflare chooses", () => {
    expect(askedWith({})).toEqual([["wiki:1"]])
  })

  test("the hint goes along, and the jurisdiction chooses the namespace first", () => {
    const hint = { locationHint: "sam" }
    expect(askedWith({ LOCATION_HINT: "sam" })).toEqual([["wiki:1", hint]])
    expect(askedWith({ JURISDICTION: "eu" })).toEqual([
      ["jurisdiction", "eu"],
      ["wiki:1"],
    ])
    const both = { LOCATION_HINT: "weur", JURISDICTION: "eu" }
    expect(askedWith(both)).toEqual([
      ["jurisdiction", "eu"],
      ["wiki:1", { locationHint: "weur" }],
    ])
  })
})

describe("from one object to another", () => {
  const EU = [["jurisdiction", "eu"], ["wiki:1"]]

  test.each(["EU", "", undefined, "us"])(
    "with JURISDICTION at %j, that of the caller is the one that counts",
    (JURISDICTION) => {
      expect(askedWith({ JURISDICTION }, { jurisdiction: "eu" })).toEqual(EU)
      expect(askedWith({ JURISDICTION }, {})).toEqual([["wiki:1"]])
    },
  )

  test("a room that was already in Europe keeps delivering to the archive there", () => {
    const { asked, namespace: ARCHIVE } = recorder()
    const change = { ...env, ARCHIVE, UPSTREAM: "embedded", JURISDICTION: "EU" }
    upstreamOf(change, "wiki:1", { jurisdiction: "eu" })
    expect(asked).toEqual(EU)
  })
})

describe("who keeps a room", () => {
  const guardOf = (change: Partial<Env>, room: string) =>
    upstreamOf({ ...env, ...change }, room, {})
  const REAL = ["wiki:acme:1", "ws:acme", "room", "test", "tests:1"]

  test.each(REAL)("%s: whoever the configuration says", (room) => {
    expect(guardOf({ UPSTREAM: "api" }, room)).toBeInstanceOf(Remote)
    expect(guardOf({ UPSTREAM: "embedded" }, room)).toBeInstanceOf(Kept)
    expect(guardOf({ UPSTREAM: undefined }, room)).toBeInstanceOf(Kept)
    expect(guardOf({ UPSTREAM: "none" }, room)).toBeNull()
  })

  test.each(["api", "embedded", "none", "database"])(
    "a `test:` room: the archive next to it, also with `%s`",
    (UPSTREAM) => {
      const change = { UPSTREAM, CALLBACK_URL: "" }
      expect(guardOf(change, "test:1")).toBeInstanceOf(Kept)
      expect(modeOf(configOf({ ...env, UPSTREAM }), "test:1")).toBe("embedded")
    },
  )

  test("with a mode that does not exist nobody answers, and that is not the same as off", async () => {
    const lost = guardOf({ UPSTREAM: "database" }, "wiki:1")
    await expect(lost?.state("doc")).rejects.toMatchObject({
      ...{ outcome: "unreachable", reason: "no upstream" },
    })
  })
})

test("what is for tests is gone soon, and the rest lasts what the configuration says", () => {
  const DAY = 86_400_000
  const config = (ARCHIVE_DAYS?: string) => configOf({ ...env, ARCHIVE_DAYS })
  expect(retentionOf(config(), "wiki:1")).toBeNull()
  expect(retentionOf(config("30"), "wiki:1")).toBe(30 * DAY)
  for (const days of [undefined, "30"])
    expect(retentionOf(config(days), "test:1")).toBe(DAY)
  expect([ttlOf("wiki:1", DAY), ttlOf("test:1", DAY)]).toEqual([DAY, 600_000])
})
