import {
  type Close,
  closeOf,
  isObject,
  MARK,
  PING,
  PONG,
  readDoc,
} from "@netunolabs/relay-contract"
import type { DocFrameView, FrameDetail, FrameRow } from "../protocol.ts"
import { docViewOf } from "./doc-view.ts"
import type { Packet } from "./wire.ts"

type Way = FrameRow["way"]
type Fields = Record<string, unknown>

/** What a frame means. */
export type Meaning = Pick<FrameRow, "type" | "about"> &
  Pick<FrameDetail, "doc" | "close" | "flaw">

const MAX_QUOTE = 80

const cut = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE)}…` : line
}
const quote = (text: string): string => `"${cut(text)}"`
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const fields = (v: unknown): Fields => (isObject(v) ? v : {})
const word = (v: unknown): string => cut(typeof v === "string" ? v : `${v}`)

const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`

const saidIn = (parts: unknown): string =>
  list(parts)
    .map((part) => {
      const { type, text, name } = fields(part)
      return type === "text" ? word(text) : `[${word(name)}]`
    })
    .join("")

const callsOf = (to: unknown): string =>
  list(to).length ? `, and calls ${list(to).map(word).join(", ")}` : ""

const blockName = (block: unknown): string =>
  block === "doc"
    ? "the doc"
    : `the conversation ${word(block).replace(/^conversation:/, "")}`

function hereSaid({ state, kit }: Fields): string {
  const { cursor, typing } = fields(kit)
  const said = [
    state === undefined ? "" : "presence",
    cursor ? "the cursor" : "",
    typing ? `typing in ${word(typing)}` : "",
  ].filter(Boolean)
  return `shares ${said.join(" and ") || "no cursor and no typing"}`
}

function peopleSaid({ set, gone }: Fields): string {
  const names = list(set).map((one) => word(fields(one).name))
  const left = list(gone).length
  return [
    names.length ? `as they are now: ${cut(names.join(", "))}` : "",
    left ? `${left} left` : "",
  ]
    .filter(Boolean)
    .join("; ")
}

/** How an answer ended that did not reach its end. */
const ENDED: Record<string, string> = {
  failed: "did not answer",
  interrupted: "interrupted",
  stopped: "stopped",
}

const messageSaid = ({ conversation, message }: Fields): string => {
  const { actor, parts, status, reason } = fields(message)
  const ended = Object.hasOwn(ENDED, `${status}`) ? ENDED[`${status}`] : ""
  const said = saidIn(parts)
  const all = [
    said || !ended ? quote(said) : "",
    ended && reason ? `${ended} (${word(reason)})` : ended,
  ]
  return `${word(actor)} in ${word(conversation)}: ${all.filter(Boolean).join(", ")}`
}

const SENT: Record<string, (frame: Fields) => string> = {
  here: hereSaid,
  event: ({ to }) =>
    list(to).length ? "an event for some people" : "an event for everyone",
  open: ({ block }) => `opens ${blockName(block)}`,
  close: ({ block }) => `closes ${blockName(block)}`,
  save: () => "asks to save now",
  field: ({ field }) => `an editor opened the field ${word(field)}`,
  post: ({ conversation, parts, to }) =>
    `writes in ${word(conversation)}: ${quote(saidIn(parts))}${callsOf(to)}`,
  stop: ({ conversation }) => `stops an answer in ${word(conversation)}`,
  retry: ({ conversation }) =>
    `asks again for an answer in ${word(conversation)}`,
}

const RECEIVED: Record<string, (frame: Fields) => string> = {
  init: ({ people }) =>
    `entered: ${count(list(people).length, "person is", "people are")} here`,
  people: peopleSaid,
  event: ({ from }) =>
    `an event ${from === null ? "from the API" : "from someone"}`,
  shut: ({ block, code }) => `${blockName(block)} does not open: ${word(code)}`,
  doc: ({ write, blocked }) =>
    `the doc opened: ${write ? "can write" : "read-only"}${blocked ? `, and it is full (${word(blocked)})` : ""}`,
  sum: () => "the sum of the doc, for the tab to check its own",
  refused: ({ code, block }) =>
    `something did not get into ${blockName(block)}: ${word(code)}`,
  conversation: ({ conversation, messages }) =>
    `the conversation ${word(conversation)} opened, with ${count(list(messages).length, "message", "messages")}`,
  message: messageSaid,
  answering: ({ conversation, turn }) =>
    `${word(fields(turn).agent)} started to answer in ${word(conversation)}`,
  turn: ({ conversation, set }) => {
    const lines = list(set).flatMap((one) => list(fields(one).lines))
    const said = lines.map((line) => fields(line).delta ?? "").join("")
    return `more of the answer in ${word(conversation)}: ${quote(said)}`
  },
  waiting: ({ conversation, waiting }) =>
    `in the queue of ${word(conversation)}: ${list(waiting).length}`,
  end: ({ conversation }) =>
    `an agent had nothing to say in ${word(conversation)}`,
  posted: ({ conversation, seq }) =>
    `saved message ${word(seq)} of ${word(conversation)}`,
}

const SAID = { sent: SENT, received: RECEIVED }

const PLAIN: Record<string, Meaning> = {
  [PING]: { type: "ping", about: "still there?" },
  [PONG]: { type: "pong", about: "yes" },
}

function changeSaid({ update }: DocFrameView): string {
  const { text = "", deleted = 0, structs = [] } = update ?? {}
  const said = [
    text ? `writes ${quote(text)}` : "",
    deleted ? `deletes ${deleted}` : "",
  ].filter(Boolean)
  if (said.length) return said.join(" and ")
  return structs.length ? "changes the shape of the doc" : "nothing new"
}

function docSaid(view: DocFrameView, way: Way): string {
  const { t, n } = view
  if (t === "saved")
    return `saved ${n ? `up to edit ${n}, and ` : ""}everything this tab received`
  if (t === "open") return `opens the doc, with editor ${view.editor}`
  if (t === "ask") return "says how far it saved, and asks for what is missing"
  if (t === "edit")
    return way === "sent"
      ? `edit ${n}: ${changeSaid(view)}`
      : `someone's edit: ${changeSaid(view)}`
  return way === "sent"
    ? `sends what the room does not have: ${changeSaid(view)}`
    : `the part of the doc that the tab is missing: ${changeSaid(view)}`
}

const unreadable = (flaw: string, type = "?"): Meaning => ({
  ...{ type, about: "could not be read", flaw },
})

function binaryMeaning(data: Buffer, isWhole: boolean, way: Way): Meaning {
  const message = readDoc(data)
  if (!message) return unreadable("not a doc binary")
  const type = `doc:${message.t}`
  if (!isWhole) return unreadable("too big to open", type)
  try {
    const doc = docViewOf(message)
    return { type, about: docSaid(doc, way), doc }
  } catch (e) {
    return unreadable(e instanceof Error ? e.message : `${e}`, type)
  }
}

function textMeaning(data: Buffer, isWhole: boolean, way: Way): Meaning {
  const text = data.toString()
  const plain = Object.hasOwn(PLAIN, text) ? PLAIN[text] : undefined
  if (plain) return plain
  if (text.startsWith(MARK))
    return {
      type: "mark",
      about:
        way === "sent"
          ? "proves that it reads"
          : "asks for proof that it reads",
    }
  if (!isWhole) {
    // Whoever writes a frame puts `t` first.
    const [, type = "?"] = /^\{"t":"([a-z]{1,16})"/.exec(text) ?? []
    return unreadable("too big to open", type)
  }
  try {
    const frame: unknown = JSON.parse(text)
    if (!isObject(frame)) return unreadable("not an object")
    const { t } = frame
    if (typeof t !== "string") return unreadable("does not say what it is")
    const say = Object.hasOwn(SAID[way], t) ? SAID[way][t] : undefined
    return {
      type: cut(t),
      about: say ? say(frame) : "the relay does not know it",
    }
  } catch {
    return unreadable("not JSON")
  }
}

function closeMeaning(data: Buffer): Meaning {
  const type = "ws:close"
  if (data.length < 2) return { type, about: "closes, without saying why" }
  const code = data.readUInt16BE(0) as (typeof Close)[keyof typeof Close]
  const [reason, name] = [data.toString("utf8", 2), closeOf(code)]
  const why = [name, reason].filter(Boolean).map(word).join(": ")
  return {
    ...{ type, close: { code, reason, name } },
    about: `closes with ${code}${why ? ` (${why})` : ""}`,
  }
}

/** Says what a decompressed frame is. Never throws: what comes from outside can be anything. */
export function meaningOf(
  op: Packet["op"],
  data: Buffer,
  isWhole: boolean,
  way: Way,
): Meaning {
  if (op === "close") return closeMeaning(data)
  if (op === "ping" || op === "pong")
    return { type: `ws:${op}`, about: "from the WebSocket itself" }
  return op === "binary"
    ? binaryMeaning(data, isWhole, way)
    : textMeaning(data, isWhole, way)
}
