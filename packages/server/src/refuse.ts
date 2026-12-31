import { CALL_STATUS, type CallRefusal } from "@netunolabs/relay-contract"

export const refuse = (code: CallRefusal): Response =>
  Response.json({ code }, { status: CALL_STATUS[code] })

/** An error in the app. The message can hold a secret, and goes only to the log here. */
export function broken(e: unknown): Response {
  console.error(e)
  return Response.json({ code: "internal" }, { status: 500 })
}
