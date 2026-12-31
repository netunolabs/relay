import { describe, expect, test } from "vitest"
import type { RelayConfig } from "../src/config.ts"
import { type StartFlags, settingsOf } from "../src/local/settings.ts"

const from = (flags: StartFlags, file: Partial<RelayConfig> | null = null) =>
  settingsOf(
    flags,
    file && { name: "acme-relay", url: "https://relay.acme.com", ...file },
  )
const API = "http://localhost:3000/internal/relay"

describe("with nothing set", () => {
  test("it is embedded, on 8790, with the example agent", () => {
    const { url, mode, api, agent, config } = from({})
    expect({ url, mode, api, agent }).toEqual({
      ...{ url: "http://127.0.0.1:8790", mode: "embedded" },
      ...{ api: null, agent: "example" },
    })
    // A name that exists in DNS would get what the rooms say, if a request escaped.
    expect(config.agentUrl).toMatch(/^http:\/\/[^/]+\.invalid\//)
  })
})

describe("netuno-relay.json", () => {
  test("gives the mode, the limits and what the rooms keep", () => {
    const limits = { docSyncMs: 5_000 }
    const file = { ...{ limits, archiveDays: 9 }, testRooms: true }
    expect(from({}, file).config).toMatchObject(file)
    expect(from({}, { upstream: "none" }).mode).toBe("none")
  })

  test("does not give the URL, the origins, the location or the name", () => {
    const { config } = from(
      {},
      {
        ...{ origins: ["https://app.acme.com"], locationHint: "sam" },
        jurisdiction: "eu",
      },
    )
    expect(config).toMatchObject({
      name: "realtime",
      url: "http://127.0.0.1:8790",
    })
    for (const field of ["origins", "locationHint", "jurisdiction"])
      expect(config).not.toHaveProperty(field)
  })

  test("loses to the command line", () => {
    const file = { upstream: "none", limits: { docSyncMs: 5_000 } } as const
    expect(from({ mode: "embedded" }, file).mode).toBe("embedded")
    expect(from({ fast: true }, file).config.limits).toEqual({
      ...{ docSyncMs: 200, conversationSyncMs: 100 },
    })
  })

  test("does not send what is written here to the live agent", () => {
    const file = { agentUrl: "https://agents.acme.com/relay" }
    const { agent, notice, config } = from({}, file)
    expect(agent).toBe("example")
    expect(config.agentUrl).toMatch(/\.invalid\//)
    expect(notice).toContain("--agent")
    expect(from({ agent: "off" }, file)).toMatchObject({
      ...{ agent: null, notice: null },
    })
    expect(from({}).notice).toBeNull()
  })

  test("in api mode, does not send the rooms of this computer to the live API", () => {
    const file = {
      ...({ upstream: "api" } as const),
      callbackUrl: "https://api.acme.com/internal/relay",
    }
    expect(() => from({}, file)).toThrow("--api")
    const { mode, config } = from({ api: API }, file)
    expect([mode, config.callbackUrl]).toEqual(["api", API])
  })
})

describe("the command line", () => {
  test("with --api, turns on api mode without the example agent", () => {
    const { mode, api, agent } = from({ api: `${API}/` })
    expect([mode, `${api}`, agent]).toEqual(["api", API, null])
  })

  test("with --agent, uses another agent instead of the example one, or none", () => {
    const url = "http://localhost:4000/relay"
    expect(from({ agent: url }).config.agentUrl).toBe(url)
    const off = from({ agent: "off" })
    expect(off.agent).toBeNull()
    expect(off.config).not.toHaveProperty("agentUrl")
  })

  test.for<[wrong: StartFlags, why: string]>([
    [{ port: "0" }, "1 to 65535"],
    [{ port: "65536" }, "1 to 65535"],
    [{ port: "80a" }, "80a"],
    [{ mode: "cloud" }, "none, embedded, api"],
    [{ mode: "api" }, "--api"],
    [{ mode: "none", api: API }, "api mode"],
    [{ api: "localhost:3000" }, "whole URL"],
    [{ api: "http://ana:1234@localhost:3000" }, "whole URL"],
    [{ api: `${API}?a=1` }, "whole URL"],
    [{ agent: "on" }, "whole URL"],
    [{ mode: "none", agent: "off" }, "embedded"],
    [{ api: API, agent: "http://localhost:4000" }, "your API"],
  ])("refuses %j and says why", ([wrong, why]) => {
    expect(() => from(wrong)).toThrow(why)
  })
})
