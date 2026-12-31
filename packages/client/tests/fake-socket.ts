import { type DocMessage, readDoc } from "@netunolabs/relay-contract"
import { vi } from "vitest"

export const INIT = '{"t":"init"}'

export class FakeSocket {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  /** Answers each ping, like a live room. */
  static answers = false
  readyState = 0
  binaryType = ""
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: unknown[] = []
  readonly url: string
  readonly protocols: unknown

  constructor(url: string, protocols: unknown) {
    this.url = url
    this.protocols = protocols
    FakeSocket.all.push(this)
  }

  static install({ answers = false } = {}) {
    FakeSocket.all = []
    FakeSocket.answers = answers
    vi.stubGlobal("WebSocket", FakeSocket)
  }

  static get current(): FakeSocket {
    const ws = FakeSocket.all.at(-1)
    if (!ws) throw new Error("no socket")
    return ws
  }

  /** The last connection to this room. */
  static to(room: string): FakeSocket {
    const ws = FakeSocket.all.findLast((one) => one.room === room)
    if (!ws) throw new Error(`no socket to ${room}`)
    return ws
  }

  get room(): string {
    const { pathname } = new URL(this.url)
    return decodeURIComponent(pathname.split("/").at(-1) ?? "")
  }

  /** What the tab already asked for in the URL. */
  get query(): URLSearchParams {
    return new URL(this.url).searchParams
  }

  send(data: unknown) {
    this.sent.push(data)
    if (FakeSocket.answers && data === "ping")
      queueMicrotask(() => this.onmessage?.({ data: "pong" }))
  }

  // As on a dead network: the close event never arrives.
  close(code: number) {
    this.readyState = 2
    this.closedWith = code
  }

  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }

  /** Opens, and the room sends the first frame. */
  accept(init: object | string = INIT) {
    this.open()
    this.say(init)
  }

  /** A frame from the room. */
  say(frame: object | string | Uint8Array) {
    this.onmessage?.({ data: wired(frame) })
  }

  /** What the client sent in JSON, in order. */
  frames(type?: string): Record<string, unknown>[] {
    return this.sent
      .filter((s) => typeof s === "string" && s.startsWith("{"))
      .map((s) => JSON.parse(String(s)) as Record<string, unknown>)
      .filter((f) => type === undefined || f.t === type)
  }

  /** What the client sent for the doc, already read. */
  docs(type?: DocMessage["t"]): DocMessage[] {
    return this.sent
      .filter((s) => s instanceof Uint8Array)
      .map(readDoc)
      .filter((m) => m !== null)
      .filter((m) => type === undefined || m.t === type)
  }

  hangUp(code: number, reason = "") {
    this.readyState = 3
    this.onclose?.({ code, reason })
  }

  /** It does not connect: the browser fires `error` and `close`, and Node 22 only `error`. */
  refuse({ closes }: { closes: boolean }) {
    this.onerror?.()
    if (closes) this.hangUp(1006)
  }
}

/** As it reaches the browser: text, or an `ArrayBuffer` with only these bytes. */
function wired(frame: object | string | Uint8Array): unknown {
  if (frame instanceof Uint8Array) return frame.slice().buffer
  if (typeof frame === "string" || frame instanceof ArrayBuffer) return frame
  return JSON.stringify(frame)
}
