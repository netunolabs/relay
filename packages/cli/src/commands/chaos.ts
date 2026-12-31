import { isObject } from "@netunolabs/relay-contract"
import { type Args, listOf, readArgs, text, toggle } from "../args.ts"
import { askOf, saidOf } from "../chaos/ask.ts"
import { CATALOG } from "../chaos/catalog.ts"
import { runningIn } from "../inspect/open.ts"
import {
  ACT_HEADER,
  API,
  type ChaosAsk,
  type ChaosDone,
  type Fault,
} from "../inspect/protocol.ts"
import { misuse, Problem } from "../problem.ts"
import type { Command } from "./command.ts"

const flags = {
  for: text("<time>", "For how long, like 500ms, 10s or 2m"),
  line: text("<connection>", "Only this connection, like c1"),
  person: text("<id>", "Only the connections of this person, like ana"),
  delay: text("<time>", "How much to delay the frames, the alarm or the call"),
  jitter: text("<time>", "How much the delay varies, up or down"),
  lose: toggle(
    "The alarm does not fire, or the answer of the API is lost on the way",
  ),
  hurry: toggle("The alarm fires now"),
  route: text("<route>", "state, sync, snapshot or turn. Default: all of them"),
  status: text("<number>", "What the API answers, from 400 to 599"),
  times: text("<number>", "How many calls fail"),
  immediate: toggle(
    "The deploy drops everyone, like the --immediate of Cloudflare",
  ),
  url: text(
    "<url>",
    "The `relay start` to act on. Default: the one in this folder",
  ),
}

type FlagName = keyof typeof flags
type Values = Args<typeof flags>["values"]

interface Action {
  /** What comes after its name. */
  target?: "<room>" | "[room]" | "[fault]"
  flags: FlagName[]
  does?: string
}

const TAB: FlagName[] = ["line", "person", "for"]
const LIST = "list"
const EPHEMERAL = "For one with --ephemeral, use --url with the URL it prints"

const ACTIONS: Record<ChaosAsk["do"] | typeof LIST, Action> = {
  hibernate: { target: "<room>", flags: ["for"] },
  crash: { target: "<room>", flags: ["for"] },
  cool: { target: "<room>", flags: ["for"] },
  deploy: { flags: ["immediate", "for"] },
  alarm: { target: "<room>", flags: ["lose", "delay", "hurry", "for"] },
  cut: { target: "[room]", flags: TAB },
  freeze: { target: "[room]", flags: TAB },
  latency: { target: "[room]", flags: ["delay", "jitter", ...TAB] },
  api: { flags: ["route", "status", "delay", "lose", "times", "for"] },
  clear: {
    target: "[fault]",
    flags: [],
    does: "Clears one fault, or all of them",
  },
  list: { flags: [], does: "Lists the faults that are on" },
}

type ActionName = keyof typeof ACTIONS
const isAction = (name: string): name is ActionName =>
  Object.hasOwn(ACTIONS, name)

const firstOf = (text: string) => text.split(". ")[0]?.replace(/\.$/, "") ?? ""

const rows = Object.entries(ACTIONS).map(
  ([name, { target, does }]): [string, string] => [
    target ? `${name} ${target}` : name,
    does ?? firstOf(CATALOG[name as keyof typeof CATALOG].does),
  ],
)

const UNITS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }

function msOf(text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  const [, amount, unit] = /^(\d+(?:[.,]\d+)?)(ms|s|m|h)$/.exec(text) ?? []
  if (!amount || !unit)
    throw misuse(`"${text}" is not a duration: use 500ms, 10s, 2m or 1h`)
  const ms =
    Number(amount.replace(",", ".")) * UNITS[unit as keyof typeof UNITS]
  return Math.round(ms)
}

/** What is not a number stays as it came, so that the refusal quotes what the person typed. */
const numberOf = (text: string | undefined) =>
  text !== undefined && /^\d+$/.test(text) ? Number(text) : text

/** Which of the ways was asked for. Two at once choose none. */
function howOf<How extends string>(
  values: Values,
  ways: Partial<Record<FlagName, How>>,
): How {
  const asked = Object.entries(ways).filter(
    ([name]) => values[name as FlagName] !== undefined,
  )
  const [[, how] = []] = asked
  if (how && asked.length === 1) return how
  const names = Object.keys(ways).map((name) => `--${name}`)
  throw misuse(`use exactly one of ${names.join(", ")}`)
}

const waysOf = (name: ActionName, values: Values) => {
  if (name === "alarm")
    return howOf(values, { lose: "lose", delay: "delay", hurry: "hurry" })
  if (name === "api")
    return howOf(values, { status: "status", delay: "slow", lose: "lost" })
  return undefined
}

function check(name: ActionName, values: Values, target: string | undefined) {
  const { flags: known, target: wanted } = ACTIONS[name]
  const odd = Object.keys(values).find(
    (flag) => flag !== "url" && !known.some((one) => one === flag),
  )
  if (odd) throw misuse(`option --${odd} does not apply to ${name}`)
  if (target && !wanted) throw misuse(`unexpected argument "${target}"`)
}

/** The request as the route expects it, or null when it is only to list. */
function askIn(args: Args<typeof flags>) {
  const [name, target] = args.rest
  const names = Object.keys(ACTIONS).join(", ")
  if (!name) throw misuse(`missing action: use one of ${names}`)
  if (!isAction(name))
    throw misuse(`cannot provoke "${name}". Available: ${names}`)
  const { values } = args
  check(name, values, target)
  if (name === LIST) return null
  return askOf({
    do: name,
    ...(name === "clear" ? { fault: target } : { room: target }),
    ...{ line: values.line, person: values.person, route: values.route },
    ...{ how: waysOf(name, values), immediate: values.immediate },
    ...{ ms: msOf(values.delay), jitter: msOf(values.jitter) },
    ...{ status: numberOf(values.status), times: numberOf(values.times) },
    for: msOf(values.for),
  })
}

async function call<T>(base: string, path: string, body?: unknown): Promise<T> {
  const act = { method: "POST", headers: { [ACT_HEADER]: "1" } }
  const res = await fetch(`${base}${API}${path}`, {
    ...(body === undefined ? {} : { ...act, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new Problem(`no \`relay start\` is running at ${base}`)
  })
  const said: unknown = await res.json().catch(() => null)
  if (res.ok && isObject(said)) return said as T
  throw new Problem(
    isObject(said) && typeof said.message === "string"
      ? said.message
      : `what answers at ${base} is not a \`relay start\` (${res.status})`,
  )
}

const leftOf = ({ until }: Fault) =>
  until === null
    ? "until someone clears it"
    : `for ${saidOf(Math.max(0, until - Date.now()))} more`

const say = (line: string) => process.stdout.write(`${line}\n`)

function hostOf(url: string): string {
  const { origin, protocol } = URL.parse(url) ?? {}
  if (origin && protocol?.startsWith("http")) return origin
  throw misuse(`"${url}" is not a URL: use one like http://127.0.0.1:8790`)
}

/** How it differs from the cloud. Only for a person: a script only needs what happened. */
function warn(ask: ChaosAsk) {
  if (ask.do === "clear" || !process.stderr.isTTY) return
  const isImmediate = ask.do === "deploy" && ask.immediate
  console.error(CATALOG[isImmediate ? "immediate" : ask.do].unlike)
}

export const chaos: Command = {
  about: "Provoke the faults of the cloud in this folder's `relay start`",
  usage: `relay chaos <action> [options]\n\nActions:\n${listOf(rows)}`,
  flags,
  async run(args) {
    const asked = readArgs(args, flags, { most: 2 })
    const ask = askIn(asked)
    const { url } = asked.values
    const base = url ? hostOf(url) : await runningIn(process.cwd(), EPHEMERAL)
    if (ask) {
      say((await call<ChaosDone>(base, "/chaos", ask)).said)
      warn(ask)
      return 0
    }
    const { faults } = await call<{ faults: Fault[] }>(base, "/faults")
    if (!faults.length) say("no faults are on")
    else say(listOf(faults.map((f) => [f.id, `${f.about}, ${leftOf(f)}`])))
    return 0
  },
}
