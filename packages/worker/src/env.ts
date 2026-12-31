import type { Archive } from "./archive/archive.ts"
import type { Person } from "./people/person.ts"
import type { Room } from "./room/room.ts"

/** The bindings as they arrive. `configOf` reads and checks them. */
export interface Env {
  ROOM: DurableObjectNamespace<Room>
  ARCHIVE: DurableObjectNamespace<Archive>
  /** The index of who is in which rooms. Without it, a kick has to name the rooms. */
  PEOPLE?: DurableObjectNamespace<Person>
  METRICS?: AnalyticsEngineDataset
  ADMISSIONS?: RateLimit
  CF_VERSION?: WorkerVersionMetadata
  PUBLIC_URL?: string
  UPSTREAM?: string
  CALLBACK_URL?: string
  AGENT_URL?: string
  ALLOWED_ORIGINS?: string
  TEST_ROOMS?: string
  KICK_INDEX?: string
  ARCHIVE_DAYS?: string
  LOCATION_HINT?: string
  JURISDICTION?: string
  LIMITS?: unknown
  VERSION?: string
  DEBUG?: string
  TICKET_PUBLIC_KEYS?: string
  INTERNAL_SECRET?: string
  CALLBACK_SECRET?: string
}
