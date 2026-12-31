import { Guest } from "../../packages/cli/src/cloud/smoke/guest.ts"
import { askTicket } from "./api/tickets.ts"
import { need } from "./env.ts"

/** Puts this person in the room of the environment, until `GHOST_UNTIL` or the end of the process. */
export function haunt(name: string, session: string) {
  const [url, person] = [need("API_URL"), `user:${name}`]
  const guest = new Guest(name, ({ room, signal }) =>
    askTicket(url, { room, person, session }, signal),
  )
  guest.enter(need("GHOST_ROOM"))
  setTimeout(() => process.exit(0), Number(need("GHOST_UNTIL")) - Date.now())
}
