import { kindOf } from "@netunolabs/relay-contract"
import { type Config, configOf } from "./config.ts"
import type { Env } from "./env.ts"
import type { Mode } from "./modes.ts"
import type { Jurisdiction } from "./places.ts"
import { Header } from "./room/door.ts"

const TEST = "test"
const TEST_TTL_MS = 600_000
const TEST_RETENTION_MS = 86_400_000

export const isTest = (room: string): boolean => kindOf(room) === TEST

/** Who keeps this room. The test rooms check a deploy before there is an API. */
export const modeOf = ({ mode }: Config, room: string): Mode | null =>
  isTest(room) ? "embedded" : mode

/** What is missing for this room to open, if anything. */
export const flawFor = ({ flaw, roomFlaw }: Config, room: string) =>
  flaw ?? (isTest(room) ? null : roomFlaw)

/** How long the room lasts after the last person leaves, if what it keeps asks for this much. */
export const ttlOf = (room: string, asked: number): number =>
  isTest(room) ? Math.min(asked, TEST_TTL_MS) : asked

/** How long its archive lasts after the last write. `null` if it never expires. */
export const retentionOf = ({ retentionMs }: Config, room: string) =>
  isTest(room) ? TEST_RETENTION_MS : retentionMs

type Place = Pick<DurableObjectId, "jurisdiction">

/**
 * The object with this name. A caller that is an object passes its own `ctx.id`: `JURISDICTION`
 * may have changed while it was live, and its pair did not move.
 */
export function stubOf<T extends Rpc.DurableObjectBranded | undefined>(
  env: Env,
  namespace: DurableObjectNamespace<T>,
  name: string,
  from?: Place,
): DurableObjectStub<T> {
  const config = configOf(env)
  const { locationHint } = config
  const { jurisdiction } = from ?? config
  const ours = jurisdiction
    ? namespace.jurisdiction(jurisdiction as Jurisdiction)
    : namespace
  return locationHint
    ? ours.getByName(name, { locationHint })
    : ours.getByName(name)
}

/** Asks a room for something, and wakes it. What the room throws reaches the caller. */
export const act = (env: Env, room: string, action: string, body: string) =>
  stubOf(env, env.ROOM, room).fetch(
    new Request(`https://room/${action}`, {
      method: "POST",
      headers: { [Header.room]: room },
      body,
    }),
  )
