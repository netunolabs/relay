import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { filesIn, withPorts } from "../src/outside/readme.ts"

const README = `A loose snippet is not a file:

\`\`\`js
await relay.kick()
\`\`\`

\`\`\`js
// server.mjs
import { Relay } from "@netunolabs/relay-server"

if (Relay) {
  listen(3000)
}
\`\`\`

- In a list:

  \`\`\`ts
  // src/ticket.ts
  export const one = {
    two: 2,
  }
  \`\`\`

\`\`\`sh
node server.mjs
\`\`\`
`

describe("the files of a README", () => {
  test("are the blocks that say their own name, without the list indent", () => {
    assert.deepEqual(Object.fromEntries(filesIn(README)), {
      "server.mjs": `import { Relay } from "@netunolabs/relay-server"

if (Relay) {
  listen(3000)
}
`,
      "src/ticket.ts": "export const one = {\n  two: 2,\n}\n",
    })
  })

  test("change the port everywhere, and complain about one they do not have", () => {
    const code = "listen(3000) // http://127.0.0.1:3000"
    assert.equal(
      withPorts(code, { 3000: 8811 }, "server.mjs"),
      "listen(8811) // http://127.0.0.1:8811",
    )
    assert.throws(
      () => withPorts(code, { 8790: 8800 }, "server.mjs"),
      /server\.mjs no longer uses port 8790/,
    )
  })
})
