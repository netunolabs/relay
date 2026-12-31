import { describe, expect, onTestFinished, test } from "vitest"
import { Engine } from "../src/local/engine.ts"
import { keysIn, publicKeysOf } from "../src/local/keys.ts"
import { sayOf } from "../src/local/logs.ts"
import { Outbound } from "../src/local/outbound.ts"
import { runtimeOf } from "../src/local/runtime.ts"
import { settingsOf } from "../src/local/settings.ts"
import { workerCode, wranglerFor } from "../src/worker.ts"
import { until } from "./tab.ts"
import { temporary } from "./temporary.ts"
import { knock, LAN } from "./web.ts"

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const

/** Only the Worker, without the CLI's door in front. */
async function engine(vars: Record<string, string> = {}) {
  const keys = await keysIn(temporary(), "http://127.0.0.1:8790")
  const wrangler = wranglerFor(settingsOf({}, null).config)
  const secrets = {
    TICKET_PUBLIC_KEYS: publicKeysOf(keys),
    INTERNAL_SECRET: keys.secret,
    CALLBACK_SECRET: keys.callbackSecret,
  }
  const said: (string | null)[] = []
  const running = await Engine.start({
    ...{ state: temporary(), warned: () => {} },
    worker: runtimeOf(
      { ...wrangler, vars: { ...wrangler.vars, ...vars } },
      ...([secrets, await workerCode()] as const),
    ),
    outbound: new Outbound({ api: null, agent: null }),
    heard: (line) => void said.push(sayOf(line)),
  })
  onTestFinished(() => running.stop())
  return {
    said,
    running,
    get: (path: string) => fetch(new URL(path, running.url)),
  }
}

describe("the Worker, without the CLI in front", { timeout: 30_000 }, () => {
  test("gives no tickets: it does not have that route", async () => {
    const { get, running } = await engine()
    expect((await get("/healthz")).status).toBe(200)
    const asked = await fetch(new URL("/_dev/ticket", running.url), {
      ...{ method: "POST", body: '{"room":"room","user":"ana"}' },
    })
    expect(asked.status).toBe(404)
  })

  test.skipIf(!LAN)("only answers this computer", async () => {
    const { running } = await engine()
    const knocked = knock(Number(running.url.port))
    await expect(knocked).rejects.toMatchObject({ code: "ECONNREFUSED" })
  })

  test("reports the settings it ignored", async () => {
    const { get, said } = await engine({ LIMITS: '{"docSyncMs":-1}' })
    await get("/healthz")
    const isSaid = () => said.some((line) => line?.includes("docSyncMs"))
    await until(isSaid, "the notice")
  })

  test("leaves the signals to the caller, which closes everything in order", async () => {
    const count = () => SIGNALS.map((name) => process.listenerCount(name))
    const before = count()
    const { running } = await engine()
    await running.restart()
    expect(count()).toEqual(before)
  })

  test("restarts at the same URL", async () => {
    const { get, running } = await engine()
    const { href } = running.url
    await running.restart()
    expect(running.url.href).toBe(href)
    expect((await get("/healthz")).status).toBe(200)
  })

  test("a room that does not exist is already asleep, and is not created", async () => {
    const { running } = await engine()
    const id = await running.idOf("Room", "nobody")
    expect(await running.hibernate("Room", id)).toBe("asleep")
    expect(running.idsOf("Room")).toEqual([])
  })
})
