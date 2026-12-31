import { join } from "node:path"
import type { Work } from "../perform.ts"
import type { Place } from "./place.ts"

const RELAY = join(import.meta.dirname, "../../..")
const LIMIT_MS = 300_000

/** The project that the Cloudflare button copies, installed and started as the button would. */
export const template =
  (place: Place): Work =>
  (step) =>
    step("the project of the Cloudflare button passes its tests", () => {
      const line = ["node", "--test", "scripts/tests/template/*.test.ts"]
      return place.start(RELAY, line).done(LIMIT_MS)
    })
