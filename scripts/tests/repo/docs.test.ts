import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  commandsIn,
  flagsIn,
  flawIn,
  wrongCommands,
} from "../../src/docs/commands.ts"
import { anchorsOf, brokenLinks, slugOf } from "../../src/docs/links.ts"
import { unknownNames } from "../../src/docs/mentions.ts"
import { pageOf } from "../../src/docs/pages.ts"
import { samplesOf } from "../../src/docs/samples.ts"

const FENCE = "```"

describe("a page", () => {
  test("keeps its line numbers without the code, and each block keeps its own", () => {
    const page = pageOf(
      "a.md",
      `# One\n\n${FENCE}ts\n[no](gone.md)\n${FENCE}\n[yes](b.md)`,
    )
    assert.deepEqual(page.lines, ["# One", "", "", "", "", "[yes](b.md)"])
    assert.deepEqual(page.fences, [
      { line: 3, lang: "ts", code: "[no](gone.md)\n", mark: null },
    ])
  })

  test("reads the mark above a block, and takes the indent of a list out", () => {
    const { fences } = pageOf(
      "a.md",
      `- In a list:\n  <!-- check page: toast -->\n  ${FENCE}tsx\n  toast()\n  ${FENCE}`,
    )
    assert.deepEqual(fences, [
      { line: 3, lang: "tsx", code: "toast()\n", mark: "check page: toast" },
    ])
  })
})

describe("the anchor of a heading", () => {
  for (const [heading, anchor] of [
    ["What your server answers", "what-your-server-answers"],
    ["The `netuno-relay.json`", "the-netuno-relayjson"],
    ["`relay chaos <fault> [room]`", "relay-chaos-fault-room"],
    ["Did it fail? Read *this*", "did-it-fail-read-this"],
    ["See [the guide](docs/a.md)", "see-the-guide"],
    ["Wire & storage", "wire--storage"],
  ] as const)
    test(heading, () => assert.equal(slugOf(heading), anchor))

  test("gets a number when it repeats, and an `<a id>` counts too", () => {
    const page = pageOf("a.md", '# Limits\n## Limits\n<a id="exact"></a>')
    assert.deepEqual([...anchorsOf(page)], ["limits", "limits-1", "exact"])
  })
})

describe("a link", () => {
  const files = [
    ...["README.md", "docs/one.md", "docs/img/a.webp"],
    ...["packages/cli/README.md", "packages/cli/src/bin.ts"],
  ]
  const flawsOf = (text: string, file = "docs/one.md") => {
    const pages = [
      pageOf(file, text),
      ...(file === "README.md" ? [] : [pageOf("README.md", "# Start here")]),
    ]
    return brokenLinks(pages, files).map(({ line, what }) => `${line} ${what}`)
  }
  const HERE = "https://github.com/netunolabs/relay"

  for (const [name, text] of [
    ["a file", "[a](../README.md)"],
    ["a folder", "[a](../packages/cli/)"],
    ["a heading", "[a](../README.md#start-here)"],
    ["an image", "![a](img/a.webp)"],
    ["the page of a folder", `[a](${HERE}/tree/main/packages/cli#readme)`],
    ["a file through GitHub", `[a](${HERE}/blob/main/README.md#start-here)`],
    ["a heading of the first page", `[a](${HERE}#start-here)`],
    ["a page of GitHub", `[a](${HERE}/security/advisories/new)`],
    ["another site", "[a](https://example.com/gone)"],
    ["code that looks like one", "`[a](gone.md)`"],
  ] as const)
    test(`opens ${name}`, () => assert.deepEqual(flawsOf(text), []))

  for (const [name, text] of [
    ["a missing file", "[a](gone.md)"],
    ["a missing heading", "[a](../README.md#gone)"],
    ["a missing heading here", "[a](#gone)"],
    ["a missing file through GitHub", `[a](${HERE}/blob/main/gone.md)`],
    ["another case of the name", "[a](../readme.md)"],
    ["a reference", "[a]: gone.md"],
    ["an HTML image", '<img src="gone.webp">'],
  ] as const)
    test(`does not open ${name}`, () => {
      const [flaw = "", ...more] = flawsOf(`\n${text}`)
      assert.match(flaw, /^2 .*(?:there is no|no such heading)/)
      assert.equal(more.length, 0)
    })

  test("is absolute in a page that npm shows", () => {
    const at = "packages/cli/README.md"
    assert.match(flawsOf("[a](../../README.md)", at)[0] ?? "", /npm shows/)
    assert.deepEqual(flawsOf(`[a](${HERE}/blob/main/README.md)`, at), [])
  })
})

describe("a name in code", () => {
  const names = {
    "@netunolabs/relay-client/react": { useRoom: "value", RelayRoom: "value" },
  } as const
  const code = "class Door {}\nconst ticketRoute = agentUrl\nroom.share(x)"
  const flawsOf = (text: string, file = "docs/one.md") =>
    unknownNames([pageOf(file, text)], names, code).map(({ what }) => what)

  for (const text of [
    ...["`useRoom()`", "`<RelayRoom id>`", "`room.share`", "`agentUrl`"],
    ...["`WebSocket`", "`Retry-After`", "`netuno-relay.json`", "`JSON.parse`"],
    ...["`src/app.tsx`", '`{ upstream: "Gone" }`', "useGone, in no code"],
    ...["`Swap from X to Y`", "`relay start`", "`acmeRelay`"],
  ])
    test(`passes: ${text}`, () => assert.deepEqual(flawsOf(text), []))

  for (const text of [
    ...["`useGone()`", "`RelayGone`", "`goneRoute`", "`room.shared`"],
    ...["`RELAY_GONE`", "`Door`"],
  ])
    test(`is caught: ${text}`, () => assert.equal(flawsOf(text).length, 1))

  test("may be internal in the pages about the inside", () => {
    assert.deepEqual(flawsOf("`Door`", "CONTRIBUTING.md"), [])
    assert.equal(flawsOf("`useGone`", "CONTRIBUTING.md").length, 1)
  })

  test("may come from a sample of the page", () => {
    const text = `\`Cursor\`\n${FENCE}tsx\n<Cursor />\n${FENCE}`
    assert.deepEqual(flawsOf(text), [])
  })
})

describe("a command", () => {
  const help = [
    "Commands:",
    "  start    Start a relay",
    "  deploy   Deploy it",
    "Options:",
    "  --port <number>  The port",
    "  --fast           Deliver sooner",
  ].join("\n")
  const lines = {
    commands: new Map(commandsIn(help).map((name) => [name, flagsIn(help)])),
    recipes: new Set(["pack"]),
  }

  test("comes from the help of the CLI", () => {
    assert.deepEqual([...lines.commands.keys()], ["start", "deploy"])
    assert.deepEqual([...flagsIn(help)], ["--port", "--fast"])
  })

  for (const line of [
    ...["npx @netunolabs/relay start --port 80", "relay start --fast"],
    ...["npx @netunolabs/relay@0.1.0 deploy", "just pack", "npm install"],
    ...['relay start --exec "vite --host"'.replace("--exec", "--port")],
    ...["npx @netunolabs/relay start --help", "relay start | jq --raw"],
  ])
    test(`passes: ${line}`, () => assert.equal(flawIn(line, lines), null))

  for (const line of [
    ...["npx @netunolabs/relay stop", "relay start --gone", "just gone"],
  ])
    test(`is caught: ${line}`, () => assert.ok(flawIn(line, lines)))

  test("never starts the package of somebody else", () => {
    const page = pageOf("a.md", `${FENCE}sh\nnpx relay start\n${FENCE}`)
    const [problem] = wrongCommands([page], lines)
    assert.equal(problem?.line, 2)
    assert.match(problem?.what ?? "", /npx @netunolabs\/relay/)
  })
})

describe("a sample", () => {
  const text = [
    ...[`${FENCE}ts`, "// src/one.ts", "export const a = 1", FENCE],
    ...["<!-- check page: toast -->", `${FENCE}tsx`],
    ...['import { x } from "y"', "return toast(x)", FENCE],
    ...[`${FENCE}ts`, "const loose = 1", FENCE],
    ...[`${FENCE}sh`, "just pack", FENCE],
  ].join("\n")

  test("is a whole file, a piece, or neither", () => {
    const { samples, unmarked } = samplesOf(pageOf("a.md", text))
    assert.deepEqual(
      samples.map(({ path, line, context, made }) => [
        path,
        line,
        context,
        made,
      ]),
      [
        ["src/one.ts", 1, undefined, []],
        ["piece-6.tsx", 6, "page", ["toast"]],
      ],
    )
    assert.deepEqual(unmarked, [10])
  })

  test("keeps the line of a piece, with its imports outside the function", () => {
    const { samples } = samplesOf(pageOf("a.md", text))
    const { code = "", shift } = samples[1] ?? {}
    assert.equal(shift, 2)
    assert.equal(
      code,
      'import { x } from "y"\nexport async function sample() {\n\nreturn toast(x)\n}\n',
    )
  })
})
