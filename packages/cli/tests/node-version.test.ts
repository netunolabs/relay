import { readFileSync } from "node:fs"
import { expect, test } from "vitest"
import { needNode, OLDEST_NODE } from "../src/node-version.ts"

test.each(["22.19.0", "22.21.1", "24.0.0", "26.15.0"])(
  "Node %s is new enough",
  (it) => {
    expect(() => needNode(it)).not.toThrow()
  },
)

test.each(["18.20.4", "22.9.0", "22.18.0"])(
  "Node %s is told which version it needs",
  (it) => {
    expect(() => needNode(it)).toThrow(
      `needs Node 22.19 or newer, and this is ${it}`,
    )
  },
)

test("it is the same Node that package.json asks for", () => {
  const file = new URL("../package.json", import.meta.url)
  const { engines } = JSON.parse(readFileSync(file, "utf8"))
  expect(engines.node).toBe(`>=${OLDEST_NODE}`)
})
