import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import { newKey } from "@netunolabs/relay-contract/keys"
import { isPublicX, type TicketKey } from "@netunolabs/relay-contract/ticket"
import { Problem } from "../problem.ts"

export const FOLDER = ".relay"
const FILE = "keys.json"
const PRIVATE = 0o600
/** The `kid` of the key of every `relay start`. */
export const LOCAL = "local"

/** What the server SDK needs to talk to the relay of this folder. */
export interface Keys {
  /** Where the last `start` was. */
  url: string
  key: TicketKey
  secret: string
  callbackSecret: string
}

export const newSecret = () => randomBytes(32).toString("base64url")

const isKeys = (v: unknown): v is Keys => {
  if (!isObject(v) || !isObject(v.key)) return false
  const { kid, d, x } = v.key
  const texts = [v.url, v.secret, v.callbackSecret, kid, d]
  return isPublicX(x) && texts.every((t) => typeof t === "string" && t !== "")
}

function read(file: string): Keys {
  let saved: unknown
  try {
    saved = JSON.parse(readFileSync(file, "utf8"))
  } catch {}
  if (isKeys(saved)) return saved
  throw new Problem(
    `cannot read the keys in ${file}. Delete the file, and the next \`relay start\` makes new ones`,
  )
}

export const hasKeys = (folder: string) => existsSync(join(folder, FILE))

/** The keys that `start` left in the folder where the command runs. */
export function savedKeys(root = process.cwd()): Keys {
  const file = join(root, FOLDER, FILE)
  if (existsSync(file)) return read(file)
  throw new Problem(
    `there are no keys in ${join(FOLDER, FILE)}: run \`npx @netunolabs/relay start\` in this folder first, without --ephemeral`,
  )
}

/** The keys of this folder, made the first time. Saves where the relay is now. */
export async function keysIn(folder: string, url: string): Promise<Keys> {
  const file = join(folder, FILE)
  const isNew = !existsSync(file)
  const kept = isNew
    ? {
        key: (await newKey(LOCAL)).privateJwk,
        ...{ url, secret: newSecret(), callbackSecret: newSecret() },
      }
    : read(file)
  const keys = { ...kept, url }
  const text = `${JSON.stringify(keys, null, 2)}\n`
  if (isNew || kept.url !== url) writeFileSync(file, text, { mode: PRIVATE })
  // The `mode` of a write only applies to a file it creates.
  chmodSync(file, PRIVATE)
  return keys
}

/** The half that the Worker receives. */
export function publicKeysOf({ key }: Keys): string {
  const { d: _, ...publicJwk } = key
  return JSON.stringify({ keys: [publicJwk] })
}

/** What your app's server reads from the environment. */
export const envOf = (keys: Keys): Record<string, string> => ({
  RELAY_URL: keys.url,
  RELAY_TICKET_KEY: JSON.stringify(keys.key),
  RELAY_INTERNAL_SECRET: keys.secret,
  RELAY_CALLBACK_SECRET: keys.callbackSecret,
})
