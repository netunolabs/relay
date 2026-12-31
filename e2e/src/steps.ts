export {
  codeOf,
  expect,
  lineOf,
  type Say,
  type Step,
  same,
  stepper,
} from "../../packages/cli/src/cloud/smoke/steps.ts"

/**
 * How a step ended. `void`: the network was bad, and the measure does not count. `skipped`: what
 * it checks does not exist in this mode.
 */
export type How = "ok" | "failed" | "void" | "skipped"

/** What a step returns when there is nothing to check, with the reason. */
export class Skipped {
  readonly why: string

  constructor(why: string) {
    this.why = why
  }
}

/** What a step measured. Past its limit the step fails, and the next ones still run. */
export class Measured {
  readonly how: How
  readonly note: string
  readonly numbers: Record<string, unknown>

  constructor(how: How, note: string, numbers: Record<string, unknown>) {
    this.how = how
    this.note = note
    this.numbers = numbers
  }
}
