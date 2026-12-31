import { runInDurableObject } from "cloudflare:test"
import {
  type Here,
  isAgent,
  type PeopleState,
} from "@netunolabs/relay-contract"
import { inside, internal, type Peer, stubOf } from "./harness.ts"

export const AGENT = "agent:writer"
export const OK = [200, { ok: true }]

/** The API shows an agent in the room. */
export async function show(name: string, change: object = {}) {
  const res = await internal(name, "presence", {
    ...{ actor: AGENT, by: "user:ana", name: "Writer", iat: Date.now() },
    ...change,
  })
  return [res.status, await res.json()]
}

/** The API asks who is in the room. */
export async function peopleIn(name: string): Promise<Here[]> {
  const res = await internal(name, "people")
  return ((await res.json()) as PeopleState).people
}

export const agentsOf = (peer: Pick<Peer, "people">): Here[] =>
  [...peer.people.values()].filter((p) => isAgent(p.actor))

export const agentOf = (peer: Pick<Peer, "people">): Here | undefined =>
  agentsOf(peer)[0]

/** Brings the deadline of every agent in the room forward by this much, in memory and on disk. */
export const hasten = (name: string, ms: number) =>
  runInDurableObject(stubOf(name), (o: DurableObject, { storage }) => {
    const { guests } = o as unknown as {
      guests: { guests: Map<string, { until: number }> }
    }
    for (const guest of guests.guests.values()) guest.until -= ms
    const earlier =
      "UPDATE guests SET guest = json_set(guest, '$.until', json_extract(guest, '$.until') - ?)"
    storage.sql.exec(earlier, ms)
  })

export const tablesOf = (name: string) =>
  inside(name, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      )
      .toArray()
      .map((t) => t.name)
      .filter((t) => !/^(_cf|sqlite)/.test(t)),
  )
