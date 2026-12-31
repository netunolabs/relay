import type { Target } from "./smoke/guest.ts"
import { type Say, stepper } from "./smoke/steps.ts"
import { walk } from "./smoke/walk.ts"

export interface SmokeOptions extends Target {
  /** Receives one line per step. */
  say: Say
}

/**
 * Walks through a test room from start to end, on a live relay, and says whether everything
 * passed. With `version`, first waits for it to be live everywhere.
 */
export async function smoke({
  say,
  ...target
}: SmokeOptions): Promise<boolean> {
  // The browser client looks for it, and Node 26 would warn in the terminal that it has no file.
  Reflect.deleteProperty(globalThis, "localStorage")
  try {
    await walk(target, stepper(say))
    return true
  } catch (e) {
    say(`FAILED  ${(e as Error).message}`)
    return false
  }
}
