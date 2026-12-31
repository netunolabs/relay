import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { isObject } from "@netunolabs/relay-contract"
import { isPublicX, type TicketKey } from "@netunolabs/relay-contract/ticket"
import type { RelayConfig } from "../config.ts"
import { folderIn } from "../local/folder.ts"
import { FOLDER } from "../local/keys.ts"
import { Problem } from "../problem.ts"

export const FILE = join(FOLDER, "cloud.json")
const PRIVATE = 0o600

/** A pair that signs the tickets of the app. */
export interface AppKey {
  /** The private half. */
  jwk: TicketKey
  /** When a deploy from here sent it to Cloudflare, whether it finished or not. */
  sent?: number
  /** When the live relay started to accept it, in epoch ms. */
  landed?: number
  /** When it was shown, to go to the app's server. */
  shown?: number
}

/** The keys of the relay in the cloud, and what this folder knows about it. */
export interface Saved {
  /** Where the last deploy left it. */
  url?: string
  /** The one that the app uses and, during a swap, the one that comes after it. */
  keys: [AppKey, AppKey?]
  /** The ones removed from here that the live relay still accepts. */
  dropped: TicketKey[]
  secret: string
  callbackSecret: string
  /** Only opens the test rooms. */
  smoke: TicketKey
}

const isText = (v: unknown) => typeof v === "string" && v !== ""

const isPrivate = (v: unknown) =>
  isObject(v) && isPublicX(v.x) && isText(v.kid) && isText(v.d)

const isTime = (v: unknown) => v === undefined || Number.isFinite(v)

const isAppKey = (v: unknown) =>
  isObject(v) && isPrivate(v.jwk) && [v.sent, v.landed, v.shown].every(isTime)

function isSaved(v: unknown): v is Saved {
  if (!isObject(v) || !Array.isArray(v.keys) || !Array.isArray(v.dropped))
    return false
  return (
    [1, 2].includes(v.keys.length) &&
    v.keys.every(isAppKey) &&
    [...v.dropped, v.smoke].every(isPrivate) &&
    [v.secret, v.callbackSecret].every(isText) &&
    (v.url === undefined || URL.canParse(`${v.url}`))
  )
}

/** The `.relay/cloud.json` of this folder, or null if `relay keys` has not run yet. */
export function savedIn(root = process.cwd()): Saved | null {
  const file = join(root, FILE)
  if (!existsSync(file)) return null
  let saved: unknown
  try {
    saved = JSON.parse(readFileSync(file, "utf8"))
  } catch {}
  if (isSaved(saved)) {
    // Brought from another computer, it arrives in a folder that git still sees.
    folderIn(root)
    return saved
  }
  throw new Problem(
    `cannot read the keys in ${file}. Put back the copy that you kept. Without one, delete the file and run \`npx @netunolabs/relay keys\`: the new keys work from the next deploy, and your app's server needs them too`,
  )
}

/** Saves all at once: a cut in the middle would lose the keys of a live relay. */
export function save(root: string, saved: Saved): void {
  folderIn(root)
  const file = join(root, FILE)
  const next = `${file}.next`
  // The `mode` of a write only applies to a file it creates, and a cut may have left this one.
  rmSync(next, { force: true })
  writeFileSync(next, `${JSON.stringify(saved, null, 2)}\n`, { mode: PRIVATE })
  renameSync(next, file)
}

/** Where the relay of this folder is: what the config says, or what the last deploy saw. */
export function addressIn(
  config: Pick<RelayConfig, "url">,
  root = process.cwd(),
): string {
  const url = config.url ?? savedIn(root)?.url
  if (url) return new URL(url).origin
  throw new Problem(
    "the URL of the relay is not known: put the `url` in netuno-relay.json, or deploy it from this folder with `npx @netunolabs/relay deploy`",
  )
}
