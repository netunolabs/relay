import { runInDurableObject } from "cloudflare:test"
import { Close } from "@netunolabs/relay-contract"
import type { Person } from "../../src/people/person.ts"
import { stubOf as stubIn } from "../../src/rooms.ts"
import { callRelay, env } from "../harness.ts"

export const REVOKED = { code: Close.kicked, reason: "revoked" }

const people = () => {
  if (!env.PEOPLE) throw new Error("the index binding is missing")
  return env.PEOPLE
}

/** The object of one name in the index, as the Worker calls it. */
export const personAt = (name: string) => stubIn(env, people(), name)

export const inPerson = <T>(
  name: string,
  run: (state: DurableObjectState, person: Person) => T,
): Promise<T> =>
  runInDurableObject(personAt(name), (person: Person, state) =>
    run(state, person),
  ) as Promise<T>

const rowsOf = <T extends Record<string, SqlStorageValue>>(
  name: string,
  table: string,
) =>
  inPerson(name, ({ storage }) => {
    const born = "SELECT 1 FROM sqlite_master WHERE name = ?"
    if (!storage.sql.exec(born, table).toArray().length) return []
    return storage.sql.exec<T>(`SELECT * FROM ${table}`).toArray()
  })

/** The rooms that the index has for someone, and until when. */
export async function roomsOf(name: string): Promise<Record<string, number>> {
  const rows = await rowsOf<{ room: string; until: number }>(name, "rooms")
  return Object.fromEntries(rows.map(({ room, until }) => [room, until]))
}

export async function kicksOf(name: string): Promise<Record<string, number>> {
  const rows = await rowsOf<{ who: string; at: number }>(name, "kicks")
  return Object.fromEntries(rows.map(({ who, at }) => [who, at]))
}

/** Kicks from every room, without saying which. */
export async function kickOut(
  who: string | string[],
  { at = Date.now(), person }: { at?: number; person?: string } = {},
) {
  const res = await callRelay("kick", { who: [who].flat(), at, person })
  return { status: res.status, body: (await res.json()) as object }
}

export const done = (rooms: number, closed: number) => ({
  ...{ status: 200, body: { rooms, closed } },
})

/** A name that no other test uses: its object is the same one in every room. */
export const someone = (kind: "user" | "agent" = "user") =>
  `${kind}:${crypto.randomUUID()}`
