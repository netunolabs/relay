import {
  conversationBlock,
  DOC,
  isAgent,
  isName,
  isPerson,
} from "@netunolabs/relay-contract"
import { need } from "../error.ts"
import { Api, reasonOf, Skip } from "./api.ts"
import { doorRules } from "./door-rules.ts"
import { CAST, type Cast, CONVERSATION } from "./fixtures.ts"
import type { Check, CheckOptions, Rule } from "./rule.ts"
import { storageRules } from "./storage-rules.ts"
import { turnRules } from "./turn-rules.ts"

export type { CheckOptions, TurnCheck } from "./rule.ts"

export interface RuleResult {
  /** The name of the rule, which does not change. */
  name: string
  what: string
  /** `skipped` is a rule that could not be checked, and `why` says what is missing. */
  outcome: "ok" | "failed" | "skipped"
  why?: string
}

const { signature, version, blank, large, tooBig } = doorRules
const { stored, repeated, gap, diverged, gone } = storageRules
const { snapshot, ahead, late, clients, ids } = storageRules
const EMBEDDED: Rule[] = [signature, version, ...Object.values(turnRules)]
const API: Rule[] = [
  ...[signature, version, blank, stored, repeated, gap, diverged, gone],
  ...[snapshot, ahead, late, clients, ids, large, tooBig],
  ...Object.values(turnRules),
]

async function judged(rule: Rule, check: Check): Promise<RuleResult> {
  const { name, what } = rule
  try {
    await rule.prove(check)
    return { name, what, outcome: "ok" }
  } catch (e) {
    const outcome = e instanceof Skip ? "skipped" : "failed"
    return { name, what, outcome, why: reasonOf(e) }
  }
}

function castOf(names: string[]): Cast {
  const [first, second] = names.filter(isPerson)
  const agent = names.find(isAgent)
  need(
    names.length === 3 && !!first && !!second && first !== second && !!agent,
    "`people` must have two `user:<id>` and an `agent:<id>`",
  )
  return { people: [first, second], agent }
}

/** Calls an API as the relay does, and says which rules it meets. A broken rule does not throw. */
export async function checkApi(options: CheckOptions): Promise<RuleResult[]> {
  const { url, callbackSecret, mode = "api", turn, people } = options
  const { conversation = CONVERSATION, doc = true } = options
  need(URL.canParse(url), `not the URL of the handler: ${url}`)
  need(!!callbackSecret, "without `callbackSecret`, the API refuses everything")
  need(isName(conversation), `not the name of a conversation: ${conversation}`)
  const chat = conversationBlock(conversation)
  const check: Check = {
    ...{ mode, turn, conversation, chat },
    blocks: doc ? [DOC, chat] : [chat],
    cast: people ? castOf(people) : CAST,
    api: new Api(url, callbackSecret, options.fetch ?? ((r) => fetch(r))),
    room: async () => options.room?.() ?? `check:${crypto.randomUUID()}`,
    since: Date.now() - 1_000,
    deleteRoom: options.deleteRoom,
  }
  const results: RuleResult[] = []
  // One at a time: the one with the large body would delay the one that times the first line.
  for (const rule of mode === "api" ? API : EMBEDDED)
    results.push(await judged(rule, check))
  return results
}
