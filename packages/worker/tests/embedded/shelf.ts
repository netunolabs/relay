import { runInDurableObject } from "cloudflare:test"
import {
  type Block,
  type LogEntry,
  type SyncBatch,
  toBase64,
} from "@netunolabs/relay-contract"
import type { Archive, Inside } from "../../src/archive/archive.ts"
import { stubOf as stubIn } from "../../src/rooms.ts"
import { CHAT_BLOCK, env, internal, textPartsOf, until } from "../harness.ts"

/** The archive of a room, as the room and the Worker call it. */
export const archiveOf = (name: string) => stubIn(env, env.ARCHIVE, name)

/** What it has of a block, through the same call that the e2e makes. */
export async function keptOf(
  name: string,
  block: Block = CHAT_BLOCK,
): Promise<Inside> {
  const res = await internal(name, "archive", { block })
  if (!res.ok) throw new Error(`archive: ${res.status}`)
  return res.json()
}

export const inArchive = <T>(
  name: string,
  run: (state: DurableObjectState) => T,
): Promise<T> =>
  runInDurableObject(archiveOf(name), (_: Archive, state) =>
    run(state),
  ) as Promise<T>

export const alarmOf = (name: string) =>
  inArchive(name, (state) => state.storage.getAlarm())

export const tablesOf = (name: string) =>
  inArchive(name, ({ storage }) =>
    storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .toArray()
      .map((t) => t.name)
      .filter((t) => !/^(_cf|sqlite)/.test(t)),
  )

const FIRST_AT = Date.now() - 3_600_000

const encoded = (value: unknown) =>
  toBase64(new TextEncoder().encode(JSON.stringify(value)))

/** A message with the id `m<seq>`. */
export const line = (
  seq: number,
  change: Partial<LogEntry> = {},
  text = `t${seq}`,
): LogEntry => ({
  ...{ seq, kind: "message", actor: "user:ana", by: null, binds: null },
  at: FIRST_AT + seq,
  data: encoded({ id: `m${seq}`, parts: textPartsOf(text), status: "done" }),
  ...change,
})

/** An edit of the doc, with the clientID that it used. */
export const edit = (seq: number, client: number, actor = "user:ana") =>
  line(seq, { kind: "update", actor, binds: [client], data: btoa(`e${seq}`) })

export const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i))

export function batchOf(
  room: string,
  entries: LogEntry[],
  block: Block = CHAT_BLOCK,
): SyncBatch {
  const [from, to] = [entries[0]?.seq ?? 0, entries.at(-1)?.seq ?? 0]
  return { room, block, from, to, entries }
}

export const store = (name: string, entries: LogEntry[], block?: Block) =>
  archiveOf(name).sync(batchOf(name, entries, block))

export const delivered = (name: string, block: Block = CHAT_BLOCK) =>
  until(async () => {
    const res = await internal(name, "info")
    const { blocks } = (await res.json()) as {
      blocks: Record<string, { seq: number; pending: number }>
    }
    const { seq = 0, pending = 0 } = blocks[block] ?? {}
    return seq > 0 && pending === 0
  }, "delivered")
