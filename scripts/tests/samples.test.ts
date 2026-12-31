import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { installInto } from "../src/app.ts"
import { badConfigs } from "../src/docs/configs.ts"
import { pageOf } from "../src/docs/pages.ts"
import { badSamples } from "../src/docs/samples.ts"
import { NAMES } from "../src/names.ts"

const names = JSON.parse(readFileSync(NAMES, "utf8"))
const FENCE = "```"

describe("the samples of the docs, against the packages", () => {
  let app = ""
  before(async () => {
    app = realpathSync(mkdtempSync(join(tmpdir(), "relay-samples-")))
    await installInto(app)
  })
  after(() => rmSync(app, { recursive: true, force: true }))

  const flawsOf = async (...blocks: string[][]) => {
    const text = blocks.map((block) => block.join("\n")).join("\n")
    const page = pageOf("a.md", text)
    const flaws = [
      ...(await badSamples([page], app, names)),
      ...(await badConfigs([page], app)),
    ]
    return flaws.map(({ line, what }) => `${line} ${what}`)
  }
  const PIECE = "<!-- check page: toast -->"
  const TYPES = [
    ...[`${FENCE}ts`, "// src/room-types.ts"],
    'import type {} from "@netunolabs/relay-client"',
    'declare module "@netunolabs/relay-client" {',
    '  interface Register { event: { type: "wave" } }',
    ...["}", FENCE],
  ]

  test("a piece finds the public names, what it makes up and the types of the page", async () => {
    const piece = [
      ...[PIECE, `${FENCE}tsx`, "const room = useRoom()"],
      "useRoomEvent((event) => { if (event.type === 'wave') toast(event) })",
      "return <b onClick={() => room.broadcast({ type: 'wave' })} />",
      FENCE,
    ]
    assert.deepEqual(await flawsOf(TYPES, piece), [])
  })

  test("a name that the package does not have is caught, at its line", async () => {
    const [flaw = "", ...more] = await flawsOf([
      ...[PIECE, `${FENCE}tsx`, "", "useGone()", FENCE],
    ])
    assert.match(flaw, /^4 TS2304: Cannot find name 'useGone'/)
    assert.equal(more.length, 0)
  })

  test("a whole file needs its imports, even next to a piece", async () => {
    const [flaw = "", ...more] = await flawsOf(
      [`${FENCE}ts`, "// src/one.ts", "export const ask = useRoom", FENCE],
      [PIECE, `${FENCE}tsx`, "useRoom()", FENCE],
    )
    assert.match(flaw, /^3 TS2304: Cannot find name 'useRoom'/)
    assert.equal(more.length, 0)
  })

  test("JavaScript is checked too, without its types", async () => {
    const file = [
      ...[`${FENCE}js`, "// server.mjs"],
      'import { Relay, Gone } from "@netunolabs/relay-server"',
      "export const relay = new Relay({ url: process.env.RELAY_URL })",
      ...["relay.kicked()", FENCE],
    ]
    const flaws = await flawsOf(file)
    assert.match(flaws.join("\n"), /^3 TS2305: .*no exported member 'Gone'/m)
    assert.match(flaws.join("\n"), /^5 TS2551: Property 'kicked'/m)
  })

  test("a netuno-relay.json is read by the CLI", async () => {
    const config = (field: string) => [
      `${FENCE}json`,
      `{ "name": "acme-relay", "origins": ["https://app.acme.com"]${field} }`,
      FENCE,
    ]
    assert.deepEqual(await flawsOf(config("")), [])
    assert.match((await flawsOf(config(', "gone": 1')))[0] ?? "", /^1 .*gone/s)
    assert.equal((await flawsOf(config(","))).length, 1)
  })
})
