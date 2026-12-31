import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Browser, chromium } from "playwright"
import { freeFrom } from "../ports.ts"
import type { Step } from "../steps.ts"
import type { Place } from "./place.ts"
import { withPorts } from "./readme.ts"

const EXAMPLE = join(import.meta.dirname, "../../../examples/react")
/** The port written in the example, which is also the default of `relay start`. */
const PORT = 8790

/** A copy of the example on a free port, and the arguments that make `relay start` use it. */
export async function copied(place: Place, name: string) {
  const app = place.copy(EXAMPLE, name)
  const port = await freeFrom(PORT)
  const file = join(app, "src/app.tsx")
  const code = readFileSync(file, "utf8")
  writeFileSync(file, withPorts(code, { [PORT]: port }, "the example"))
  return { app, port, args: port === PORT ? [] : ["--port", `${port}`] }
}

/** The Chrome of this machine: nothing to download. A signal goes through our cleanup, not its own. */
export async function openChrome(place: Place): Promise<Browser> {
  const browser = await chromium.launch({
    channel: "chrome",
    ...{ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false },
  })
  place.onClear(() => browser.close())
  return browser
}

/** A step that leaves something for the next ones. */
export async function made<T>(
  step: Step,
  name: string,
  work: () => Promise<T>,
) {
  const got: T[] = []
  await step(name, async () => void got.push(await work()))
  return got[0] as T
}
