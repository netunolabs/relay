import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test"
import { questionsOf, type TurnRequest } from "@netunolabs/relay-contract"
import { expect, test } from "vitest"
import {
  AGENT,
  ConversationTab,
  rows,
  savedOf,
  stateOf,
  textOf,
} from "./conversation-peer.ts"
import {
  abort,
  CHAT_BLOCK,
  expire,
  type FakeApi,
  info,
  kick,
  mockApi,
  stubOf,
  until,
  wait,
  wiki,
} from "./harness.ts"

const STORM_MS = 6_000
const LONG = 45_000
const ANA = "user:ana"
/** Loses access all the time, and comes back. */
const BRUNO = "user:bruno"
const AGENTS = [AGENT, "agent:reviewer"]
const WORDS = 6

const pick = <T>(...options: T[]): T =>
  options[Math.floor(Math.random() * options.length)] as T

/** What an agent says to the end, one word per mark. */
const wordsOf = (turn: string) =>
  Array.from({ length: WORDS }, (_, i) => `${turn.slice(5, 9)}-${i} `)

const MOODS = ["ok", "ok", "ok", "cut", "error", "junk", "refused", "down"]

/** An agent that sometimes fails, vanishes or says what it should not. */
function speak({ turn, after }: TurnRequest, mood = pick(...MOODS)): Response {
  const line = (o: object) => new TextEncoder().encode(`${JSON.stringify(o)}\n`)
  if (mood === "refused") return new Response("", { status: 429 })
  if (mood === "down") return new Response("", { status: 503 })
  const marks = after !== undefined || Math.random() < 0.7
  const words = wordsOf(turn)
  const stop = mood === "ok" ? WORDS : Math.ceil(Math.random() * WORDS)
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      try {
        for (let i = Number(after ?? 0); i < stop; i++) {
          // The mark is one word late: what came after it arrives again.
          if (marks) out.enqueue(line({ type: "mark", cursor: `${i}` }))
          out.enqueue(line({ type: "text", delta: words[i] }))
          await wait(Math.random() * 40)
        }
        if (mood === "junk") out.enqueue(new TextEncoder().encode("junk\n"))
        if (mood === "error") out.enqueue(line({ type: "error", code: "x" }))
        if (mood === "ok") out.enqueue(line({ type: "finish" }))
        out.close()
      } catch {}
    },
  })
  return new Response(body)
}

/** A tab that always comes back, and sends again what the room did not confirm. */
class Stubborn {
  readonly unsent = new Map<string, string[]>()
  /** Each question, once per agent: `message agent`. */
  readonly asked: string[] = []
  tab: ConversationTab | null = null
  posts = 0
  shuts = 0
  readonly who: string
  private readonly name: string

  constructor(name: string, who: string) {
    this.name = name
    this.who = who
  }

  post(...to: string[]) {
    const id = `${this.who.slice(5)}-${this.posts++}`
    this.unsent.set(id, to)
    this.asked.push(...to.map((agent) => `${id} ${agent}`))
    this.send(id)
  }

  private send(id: string) {
    try {
      this.tab?.post("hi", id, this.unsent.get(id))
    } catch {}
  }

  async up(): Promise<boolean> {
    for (const { id } of this.tab?.of("posted") ?? [])
      this.unsent.delete(id as string)
    if (!this.tab || this.tab.closed) {
      const tab = await ConversationTab.open(this.name, this.who)
      if (tab.closed) return false
      this.tab = tab
      if (!tab.isShut) for (const id of this.unsent.keys()) this.send(id)
    }
    if (!this.tab.isShut) return true
    // The API did not answer the load: the connection goes on, and the conversation is asked for
    // again on it.
    this.shuts++
    // The storm may have just closed it, and the tab only hears that later.
    try {
      this.tab.send({ t: "open", block: CHAT_BLOCK })
    } catch {}
    return false
  }

  // With the queue full, the message is refused: whoever asked tries again.
  async insist(): Promise<boolean> {
    if (await this.up()) for (const id of this.unsent.keys()) this.send(id)
    await wait(200)
    await this.up()
    return !this.unsent.size
  }
}

async function rage(name: string, api: FakeApi, all: Stubborn[]) {
  const later: Promise<unknown>[] = []
  const soon = (job: Promise<unknown>) => void later.push(job.catch(() => {}))
  const revoke = async () => {
    const at = Date.now() - pick(1, 130_000)
    await (await kick(name, BRUNO, at)).text()
  }
  const some = () => pick(...all)
  const acts: (() => unknown)[] = [
    () => (api.sync = pick("ok", "ok", "down", "drop-ack")),
    () => (api.state = pick("ok", "ok", "ok", "down")),
    () => soon(evictDurableObject(stubOf(name))),
    () => abort(name),
    () => soon(expire(name)),
    () => soon(runDurableObjectAlarm(stubOf(name))),
    () => soon(revoke()),
    () => some().tab?.ws.close(1000),
    ...Array(6).fill(() => some().up()),
    ...Array(4).fill(() => some().post()),
    ...Array(5).fill(() => some().post(pick(...AGENTS))),
    () => some().post(...AGENTS),
  ]
  // The first load always fails: once a load works, the room does not ask for the state again.
  api.state = "down"
  await all[0]?.up()
  const end = Date.now() + STORM_MS
  while (Date.now() < end) {
    await pick(...acts)()
    await wait(Math.random() * 40)
  }
  await Promise.race([Promise.all(later), wait(5_000)])
  api.sync = "ok"
  api.state = "ok"
  // With bad luck in the comebacks, a single answer gives up in 50 s, more than the wait here.
  api.on.set("turn", (body) => speak(JSON.parse(body), "ok"))
}

test("in a storm, each message gets in once and each question has an end", async () => {
  const api = mockApi()
  api.on.set("turn", (body) => speak(JSON.parse(body)))
  const name = wiki()
  const all = [ANA, BRUNO].map((who) => new Stubborn(name, who))
  await rage(name, api, all)
  for (const one of all) await until(() => one.insist(), "all posted", LONG)
  await until(
    async () => {
      const { answering, waiting } = await stateOf(name)
      return !answering.length && !waiting
    },
    "all answered",
    LONG,
  )
  await until(
    async () => {
      const { pending } = await expire(name)
      return pending === 0
    },
    "delivered",
    LONG,
  )
  expect(all[0]?.shuts).toBeGreaterThan(0)
  expect((await info(name)).stopped).toBeNull()
  const log = api.log(name)
  expect(log.map((e) => e.seq)).toEqual(log.map((_, i) => i + 1))
  const saved = log.map((e) => ({ ...savedOf(e), actor: e.actor, by: e.by }))
  for (const { who, posts } of all) {
    const mine = saved.filter((m) => m.actor === who).map((m) => m.id)
    const prefix = who.slice(5)
    expect([...mine].sort()).toEqual(
      Array.from({ length: posts }, (_, i) => `${prefix}-${i}`).sort(),
    )
  }

  const answers = saved.filter((m) => AGENTS.includes(m.actor))
  expect(new Set(answers.map((m) => m.id)).size).toBe(answers.length)
  // A kicked person takes along what they asked. The questions of others always have an end, and
  // only one.
  const ended = answers
    .filter((m) => m.reason !== "revoked")
    .flatMap((m) => questionsOf(m).map((id) => `${id} ${m.actor}`))
  const [ana = [], bruno = []] = all.map(({ who, asked }) => [
    ended.filter((q) => q.startsWith(who.slice(5))).sort(),
    [...asked].sort(),
  ])
  expect(ana[0]).toEqual(ana[1])
  expect(new Set(bruno[0]).size).toBe(bruno[0]?.length)
  for (const { id, status, parts } of answers)
    if (status === "done") expect(textOf(parts)).toBe(wordsOf(id).join(""))

  await all[0]?.up()
  const { list } = await ConversationTab.open(name, "user:carla")
  expect(list.map((m) => m.id)).toEqual(saved.slice(-50).map((m) => m.id))
  expect(await rows(name, "turns")).toEqual([])
  expect(await rows(name, "calls")).toEqual([])
}, 240_000)
