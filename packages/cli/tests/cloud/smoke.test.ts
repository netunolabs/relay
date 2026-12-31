import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import { answerTo } from "../../src/cloud/smoke/guest.ts"
import { turnedAway } from "../../src/cloud/smoke/walk.ts"
import { type SmokeOptions, smoke } from "../../src/cloud/smoke.ts"
import { MODES, type Mode } from "../../src/config.ts"
import { savedKeys } from "../../src/local/keys.ts"
import { startIn } from "../running.ts"
import { temporary } from "../temporary.ts"
import { openAll, serve } from "../web.ts"

const SLOW = { timeout: 60_000 }

/** A real relay on this machine, with this config, and what the smoke test needs from it. */
async function relayWith(
  config: object,
  ...args: string[]
): Promise<Omit<SmokeOptions, "say">> {
  const root = temporary()
  const all = { name: "acme-relay", url: "https://relay.acme.test", ...config }
  writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(all))
  const running = await startIn(root, ...args)
  onTestFinished(() => void running.stop())
  const { key, secret } = savedKeys(root)
  return { url: running.url, key, secret }
}

async function walked(options: Omit<SmokeOptions, "say">) {
  const said: string[] = []
  const ok = await smoke({ ...options, say: (line) => void said.push(line) })
  return { ok, said }
}

describe("the smoke test on a live relay", () => {
  const ways: Record<Mode, string[]> = {
    none: ["--mode", "none"],
    embedded: [],
    // Nothing answers there: a test room cannot depend on the app.
    api: ["--api", "http://127.0.0.1:9/internal/relay"],
  }

  for (const mode of MODES)
    test(`passes every step in ${mode} mode`, SLOW, async () => {
      const { ok, said } = await walked(await relayWith({}, ...ways[mode]))
      expect(said.filter((line) => !line.startsWith("ok  "))).toEqual([])
      expect(ok).toBe(true)
      expect(said[0]).toContain(`in ${mode} mode`)
      expect(said.at(-1)).toContain("a deleted room closes for everyone")
    })

  test(
    "without the test rooms, only checks the door, and says so",
    SLOW,
    async () => {
      const { ok, said } = await walked(await relayWith({ testRooms: false }))
      expect(ok).toBe(true)
      expect(said).toEqual([expect.stringContaining("test rooms are closed")])
    },
  )

  test("waits for the delivery as long as the config asks", SLOW, async () => {
    const config = { limits: { docSyncMs: 11_000 } }
    const { ok, said } = await walked({ ...(await relayWith(config)), config })
    expect(said.at(-1)).toContain("a deleted room closes for everyone")
    expect(ok).toBe(true)
  })

  test(
    "with a secret that is not its own, fails and says why",
    SLOW,
    async () => {
      const target = await relayWith({})
      const { ok, said } = await walked({ ...target, secret: "other" })
      expect(ok).toBe(false)
      expect(said).toEqual([expect.stringMatching(/^FAILED .*unauthenticated/)])
      expect(said.join()).not.toContain(target.secret)
    },
  )

  test(
    "does not take something else at that URL for a relay",
    SLOW,
    async () => {
      const server = createServer((_, res) => res.end("<html>")).listen(0)
      onTestFinished(() => void server.close())
      await once(server, "listening")
      const { port } = server.address() as { port: number }
      const { key, secret } = await relayWith({})
      const url = `http://127.0.0.1:${port}`
      const { ok, said } = await walked({ url, key, secret })
      expect(ok).toBe(false)
      expect(said.join()).toMatch(/is not a relay|something else|unreachable/)
    },
  )
})

test("a guest at a silent door gives up, and lets go of the connection", async () => {
  const { url, server } = await serve(() => {})
  openAll(server)
  const left = Promise.withResolvers<void>()
  server.on("upgrade", (_, socket) =>
    socket.once("data", () => left.resolve()).once("end", () => left.resolve()),
  )
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] })
  onTestFinished(() => void vi.useRealTimers())
  const answer = answerTo(url.origin, "test:silent", "a-ticket").catch(String)
  await once(server, "upgrade")
  await vi.advanceTimersByTimeAsync(11_000)
  expect(await answer).toContain("the answer of the door")
  await left.promise
})

test("without encryption, a refusal by the relay or a redirect to the same URL on https is fine", () => {
  const url = "https://relay.acme.com"
  const said = (status: number, location = "") =>
    turnedAway(url, { status, location, body: "" })
  expect(said(403)).toBe("the relay refuses")
  expect(said(301, `${url}/healthz`)).toBe("the zone redirects to https")
  expect(said(200)).toBeNull()
  expect(said(301, "http://relay.acme.com/x")).toBeNull()
  expect(said(301, "https://relay.acme.com.br/healthz")).toBeNull()
})
