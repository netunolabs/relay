import { memoryStore } from "@netunolabs/relay-server/memory"
import { toNode } from "@netunolabs/relay-server/node"
import { expect, onTestFinished, test } from "vitest"
import { openStage } from "./stage.ts"
import { until } from "./tab.ts"
import { serve } from "./web.ts"

const MOVED = "/relay/moved"

test("a redirect does not take what people wrote to another URL", async () => {
  const seen: string[] = []
  let handle: ReturnType<typeof toNode> | undefined
  const { url } = await serve((req, res) => {
    const path = req.url ?? ""
    seen.push(path)
    if (path.includes("/state")) return void handle?.(req, res)
    if (path.startsWith(MOVED)) return void res.end("{}")
    res.writeHead(307, { location: path.replace("/relay", MOVED) }).end()
  })
  const stage = await openStage({ api: `${url}relay` })
  onTestFinished(() => stage.stop())
  handle = toNode(stage.relay.handler(memoryStore()))

  const [ana] = await stage.pair("wiki")
  const { conversation } = await ana.chat()
  conversation.post({ text: "a secret", to: ["agent:echo"] })
  const failed = () =>
    conversation.get().messages.find(({ status }) => status === "failed")
  expect((await until(failed, "the end of the turn")).reason).toBe("http_307")
  const outcomes = () =>
    stage.measured.flatMap((one) => (one.of === "sync" ? one.outcome : []))
  await until(() => outcomes().length, "the delivery that did not work")
  expect(new Set(outcomes().map(String))).toEqual(new Set(["307"]))
  expect(seen).toContain("/relay/turn")
  expect(seen.filter((path) => path.startsWith(MOVED))).toEqual([])
}, 90_000)
