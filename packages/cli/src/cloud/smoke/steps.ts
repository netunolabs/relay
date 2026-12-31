import { RelayError } from "@netunolabs/relay-server"

export type Say = (line: string) => void

/** Runs a check. What it returns is printed next to its name. */
export type Step = (name: string, work: () => Promise<unknown>) => Promise<void>

export function expect(ok: boolean, what: string) {
  if (!ok) throw new Error(what)
}

/** Compares as JSON: shows what came instead. */
export function same(got: unknown, want: unknown, what: string) {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)]
  if (g !== w) throw new Error(`${what}: got ${g}, not ${w}`)
}

/** The code that the relay refused with, or "entered". */
export const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "entered",
    (e) => (e instanceof RelayError ? e.code : String(e)),
  )

export const lineOf = (how: string, name: string, ms: number, note: unknown) =>
  `${how}  ${name.padEnd(60)} ${String(ms).padStart(6)} ms  ${note ?? ""}`.trimEnd()

export const stepper =
  (say: Say): Step =>
  async (name, work) => {
    const began = performance.now()
    const note = await work().catch((e: Error) => {
      throw new Error(`${name}: ${e.message}`, { cause: e })
    })
    const ms = Math.round(performance.now() - began)
    say(lineOf("ok", name, ms, note))
  }
