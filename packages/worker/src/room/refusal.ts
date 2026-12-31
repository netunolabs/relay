import { CALL_STATUS, type CallRefusal } from "@netunolabs/relay-contract"

/** Why a request from the API was not served. */
export const refusal = (code: CallRefusal, more: object = {}): Response =>
  Response.json({ code, ...more }, { status: CALL_STATUS[code] })
