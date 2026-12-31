import { newKey, parseKick } from "@netunolabs/relay-server/protocol"

export const kick = parseKick({})
export const pair = newKey("k1")
export const publicKey = async () => (await pair).publicJwk
