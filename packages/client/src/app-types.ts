import type { Connection } from "@netunolabs/relay-contract"
import type { Register } from "./index.ts"
import type { EventInfo, Me, Person, PresenceState } from "./presence.ts"

type Given<Key extends string, Otherwise> =
  Register extends Record<Key, infer T> ? T : Otherwise

/** What the app shares in presence. It comes from another tab, which may run an old version. */
export type AppPresence = Given<"presence", PresenceState>
export type AppEvent = Given<"event", unknown>

export type AppMe = Me<AppPresence>
export type AppPerson = Person<AppPresence>
export type AppConnection = Connection<AppPresence>
export type AppEventInfo = EventInfo<AppPresence>
