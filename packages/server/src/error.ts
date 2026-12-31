import { CALL_STATUS, type CallRefusal } from "@netunolabs/relay-contract"

/** `unreachable`: what answered was not the relay, or nothing did. `timeout`: it passed the deadline, or your `signal`. */
export type RelayErrorCode = CallRefusal | "unreachable" | "timeout"

interface Details {
  status?: number
  failed?: string[]
  cause?: unknown
}

export const isRefusal = (v: unknown): v is CallRefusal =>
  typeof v === "string" && Object.hasOwn(CALL_STATUS, v)

const statusOf = (code: RelayErrorCode): number =>
  code === "unreachable" || code === "timeout" ? 0 : CALL_STATUS[code]

/** Every error of this package. */
export class RelayError extends Error {
  override readonly name = "RelayError"
  readonly code: RelayErrorCode
  /** The status of the answer, or 0 if there was none. */
  readonly status: number
  /**
   * On a `kick`, the rooms that may still have someone: repeat with them and the same `at`. If it is
   * empty, nobody knows which they are: repeat the same call.
   */
  readonly failed: string[]

  constructor(code: RelayErrorCode, message: string, details: Details = {}) {
    const { status = statusOf(code), failed = [], cause } = details
    super(message, { cause })
    this.code = code
    this.status = status
    this.failed = failed
  }
}

/** Checks what comes from the code that uses the package, before it leaves here. */
export function need(ok: boolean, what: string): asserts ok {
  if (!ok) throw new RelayError("bad_request", what)
}
