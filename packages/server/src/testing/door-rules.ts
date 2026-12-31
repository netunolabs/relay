import { DOC } from "@netunolabs/relay-contract"
import { MAX_CALL_BYTES } from "@netunolabs/relay-contract/calls"
import {
  Dropped,
  described,
  type Forged,
  isRefused,
  must,
  mustBe,
  nameOf,
  type Route,
  routes,
} from "./api.ts"
import {
  batchOf,
  clientOf,
  drawing,
  entriesOf,
  post,
  updateOf,
} from "./fixtures.ts"
import { askOf } from "./listener.ts"
import { type Check, needDoc, type Rule } from "./rule.ts"

const BLANK = { last: 0, snapshot: null, entries: [], clients: [] }

async function mustBeBlank({ api, blocks }: Check, room: string) {
  for (const block of blocks) {
    const { last, snapshot, entries, clients } = await api.state(room, block)
    const state = { last, snapshot, entries, clients }
    mustBe(state, BLANK, `the \`state\` of \`${block}\``)
  }
}

/** A good request to each route that this mode uses. */
function openRoutes(check: Check, room: string): Route[] {
  const { mode, turn, since, cast, blocks, conversation } = check
  const agent = turn ?? { agent: cast.agent, by: cast.people[0] }
  const asked = routes.turn(askOf(agent, { room, conversation }, since))
  if (mode === "embedded") return [asked]
  return [
    ...blocks.flatMap((block) => [
      routes.sync(batchOf(room, block, entriesOf(check, block, 1, 1))),
      routes.state(room, block),
    ]),
    ...(blocks.includes(DOC) ? [routes.snapshot(drawing(room, 0))] : []),
    asked,
  ]
}

const signature: Rule = {
  name: "signature",
  what: "Only what the relay signed gets in: the rest is refused, and nothing is saved",
  async prove(check) {
    const room = await check.room()
    for (const route of openRoutes(check, room)) {
      const forgeries: [string, Forged][] = [
        ["with another secret", { secret: crypto.randomUUID() }],
        ["without a signature", { isUnsigned: true }],
      ]
      const { body } = route
      if (body !== undefined)
        forgeries.push(["with another body", { sent: `${body} ` }])
      for (const [how, forged] of forgeries) {
        const said = await check.api.ask(route, forged)
        const name = `\`${nameOf(route)}\` ${how}`
        must(isRefused(route, said), `${name} answered ${described(said)}`)
      }
    }
    if (check.mode === "api") await mustBeBlank(check, room)
  },
}

const version: Rule = {
  name: "version",
  what: "A call of another protocol version is refused",
  async prove(check) {
    const room = await check.room()
    const headers = { "x-realtime-protocol": "realtime.v0" }
    for (const route of openRoutes(check, room)) {
      const said = await check.api.ask(route, { headers })
      const what = `\`${nameOf(route)}\` answered ${described(said)}`
      must(isRefused(route, said), what)
    }
  },
}

const blank: Rule = {
  name: "blank",
  what: "A block that nobody used comes back empty, with `last: 0`, not as deleted",
  async prove(check) {
    await mustBeBlank(check, await check.room())
  },
}

// A full doc is 4 MB, and its plain text fits in another 3.
const FULL_DOC = 4_000_000
const FULL_TEXT = 3_000_000

const large: Rule = {
  name: "large",
  what: "The snapshot of the largest doc, about 9 MB, gets in and comes back whole",
  async prove(check) {
    needDoc(check)
    const { api } = check
    const room = await check.room()
    await api.store(batchOf(room, DOC, entriesOf(check, DOC, 1, 1)))
    const data = updateOf(clientOf(1), "a".repeat(FULL_DOC))
    const text = { check: "a".repeat(FULL_TEXT) }
    await api.snapshot(drawing(room, 1, { data, text }))
    const { snapshot } = await api.state(room, DOC)
    must(
      snapshot?.data === data,
      "the snapshot came back different from what went in",
    )
  },
}

const tooBig: Rule = {
  name: "too-big",
  what: "A body of more than 12 MB is refused, and nothing is saved",
  async prove(check) {
    const { api, since, chat, cast } = check
    const room = await check.room()
    const line = post(1, since, cast)
    const sync = routes.sync(
      batchOf(room, chat, [{ ...line, data: "A".repeat(MAX_CALL_BYTES.api) }]),
    )
    try {
      const said = await api.ask(sync)
      must(isRefused(sync, said), `\`sync\` answered ${described(said)}`)
    } catch (e) {
      // One that refuses without reading can close the connection before the answer arrives.
      if (!(e instanceof Dropped)) throw e
    }
    await mustBeBlank(check, room)
  },
}

export const doorRules = { signature, version, blank, large, tooBig }
