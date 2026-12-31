import { once } from "node:events"
import { createServer } from "node:http"
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest"
import { chaos } from "../src/commands/chaos.ts"
import type { ChaosDone, Fault } from "../src/inspect/protocol.ts"
import { freePort, startIn } from "./running.ts"
import { Tab, until } from "./tab.ts"
import { temporary } from "./temporary.ts"

let out = ""
beforeEach(() => {
  out = ""
  vi.spyOn(process.stdout, "write").mockImplementation((piece) => {
    out += piece
    return true
  })
  return () => vi.restoreAllMocks()
})

interface Heard {
  route: string
  isActing: boolean
  body: unknown
}

/** Answers in place of `start`, and keeps what it heard. */
async function standIn(status: number, answer: unknown) {
  const heard: Heard[] = []
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const piece of req) body += piece
    heard.push({
      route: `${req.method} ${req.url}`,
      isActing: "x-realtime-inspect" in req.headers,
      body: body && JSON.parse(body),
    })
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(answer))
  }).listen(0, "127.0.0.1")
  onTestFinished(() => void server.close())
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("the server has no port")
  return { heard, url: `http://127.0.0.1:${address.port}` }
}

const done: ChaosDone = { said: "done", faults: [] }

describe("what you type becomes the request", () => {
  test.for<[line: string, body: Record<string, unknown>]>([
    ["hibernate room", { do: "hibernate", room: "room" }],
    ["deploy --immediate", { do: "deploy", immediate: true }],
    [
      "alarm room --delay 1m",
      { do: "alarm", room: "room", how: "delay", ms: 60_000 },
    ],
    [
      "alarm room --lose --for 2m",
      { do: "alarm", room: "room", how: "lose", for: 120_000 },
    ],
    ["freeze --for 1.5h", { do: "freeze", for: 5_400_000 }],
    ["cut --line c1", { do: "cut", line: "c1" }],
    [
      "latency room --person ana --delay 1,5s --jitter 50ms",
      {
        ...{ do: "latency", room: "room", person: "user:ana" },
        ...{ ms: 1_500, jitter: 50 },
      },
    ],
    [
      "api --route sync --status 503 --for 10s",
      { do: "api", route: "sync", how: "status", status: 503, for: 10_000 },
    ],
    ["api --lose --times 2", { do: "api", route: "*", how: "lost", times: 2 }],
    ["clear f1", { do: "clear", fault: "f1" }],
    ["clear", { do: "clear" }],
  ])("relay chaos %s", async ([line, body]) => {
    const { url, heard } = await standIn(200, done)
    expect(await chaos.run([...line.split(" "), "--url", url])).toBe(0)
    const route = "POST /_inspect/api/chaos"
    expect(heard).toEqual([{ route, isActing: true, body }])
    expect(out).toBe("done\n")
  })
})

describe("a mistake is refused before any request goes out", () => {
  test.for<[line: string, why: string]>([
    ["", "missing action"],
    ["explode room", 'cannot provoke "explode"'],
    ["toString", 'cannot provoke "toString"'],
    ["hibernate", "missing room"],
    [
      "hibernate room --status 503",
      "option --status does not apply to hibernate",
    ],
    ["deploy room", 'unexpected argument "room"'],
    ["freeze --for 10", '"10" is not a duration: use 500ms, 10s, 2m or 1h'],
    ["freeze --for 0s", "the time limit"],
    ["alarm room", "--lose, --delay, --hurry"],
    ["alarm room --lose --hurry", "exactly one"],
    ["api --route sync", "--status, --delay, --lose"],
    ["api --status abc", 'not "abc"'],
  ])("relay chaos %s", async ([line, why]) => {
    const { url, heard } = await standIn(200, done)
    const args = [...line.split(" ").filter(Boolean), "--url", url]
    const refused = chaos.run(args)
    await expect(refused).rejects.toMatchObject({ exit: 2 })
    await expect(refused).rejects.toThrow(why)
    expect(heard).toEqual([])
  })
})

describe("relay chaos list", () => {
  const list = async (faults: Fault[]) => {
    const { url, heard } = await standIn(200, { faults })
    expect(await chaos.run(["list", "--url", url])).toBe(0)
    expect(heard[0]?.route).toBe("GET /_inspect/api/faults")
  }

  test("prints each fault and when it ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => void vi.useRealTimers())
    await list([
      {
        ...{ id: "f1", do: "freeze", about: "everyone: nothing gets through" },
        until: Date.now() + 9_990,
      },
      { id: "f12", do: "cut", about: "everyone: no network", until: null },
    ])
    expect(out).toMatch(
      /^ {2}f1 +everyone: nothing gets through, for 10 s more\n/,
    )
    expect(out).toContain(
      "f12  everyone: no network, until someone clears it\n",
    )
  })

  test("says when there are none", async () => {
    await list([])
    expect(out).toBe("no faults are on\n")
  })
})

describe("when no `relay start` answers", () => {
  test("a refusal from `start` is printed in its own words", async () => {
    const refusal = { code: "refused", message: "room x does not exist" }
    const { url } = await standIn(400, refusal)
    const refused = chaos.run(["crash", "x", "--url", url])
    await expect(refused).rejects.toMatchObject({
      ...{ exit: 1, message: "room x does not exist" },
    })
  })

  test.for([404, 200])(
    "another server at the URL, which answers %i to everything, is not a `start`",
    async (status) => {
      const { url } = await standIn(status, null)
      for (const line of [["list"], ["hibernate", "room"]])
        await expect(chaos.run([...line, "--url", url])).rejects.toThrow(
          `what answers at ${url} is not a \`relay start\` (${status})`,
        )
    },
  )

  test("with nothing at the URL, says what is missing", async () => {
    const url = `http://127.0.0.1:${await freePort()}`
    await expect(chaos.run(["deploy", "--url", url])).rejects.toThrow(
      `no \`relay start\` is running at ${url}`,
    )
  })

  test("without --url, looks for the `start` of this folder", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(temporary())
    await expect(chaos.run(["deploy"])).rejects.toThrow(
      /in this folder.+with --ephemeral, use --url/,
    )
  })
})

test("against a real `start`, freezes a tab, lists the fault and clears it", async () => {
  const root = temporary()
  const running = await startIn(root)
  onTestFinished(async () => void (await running.stop()))
  vi.spyOn(process, "cwd").mockReturnValue(root)
  const [ana, bia] = [
    new Tab(running.url, "ana", "room"),
    new Tab(running.url, "bia", "room"),
  ]
  onTestFinished(() => {
    ana.leave()
    bia.leave()
  })
  const mine = await (await ana.entered()).text()
  const hers = await (await bia.entered()).text()

  await chaos.run(["freeze", "room", "--person", "bia"])
  mine.write("in the dark")
  await mine.saved()
  expect(hers.read()).not.toContain("in the dark")
  await chaos.run(["list"])
  expect(out).toMatch(/f1 .*user:bia in room.*until someone clears it/)

  await chaos.run(["clear"])
  await until(() => hers.read().includes("in the dark"), "the doc reaches bia")
  await expect(chaos.run(["crash", "other"])).rejects.toThrow("other")
}, 60_000)
