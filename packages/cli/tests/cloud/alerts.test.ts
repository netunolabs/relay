import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test, vi } from "vitest"
import type { Policy, PolicyBody } from "../../src/cloud/alerts/policies.ts"
import { wantedFor } from "../../src/cloud/alerts/wanted.ts"
import { alerts } from "../../src/commands/alerts.ts"
import {
  ACCOUNT,
  type Asked,
  cloudflare,
  standIn,
  TOKEN,
  terminal,
  watchTerminal,
} from "./cloudflare.ts"

watchTerminal()

const EMAIL = "team@acme.com"
const at = ["--email", EMAIL]

/** A Cloudflare that has these alerts, and keeps the ones it gets. */
function keeping(all: Policy[] = []) {
  const asked = cloudflare(({ method, path, body }) => {
    const id = path.split("/")[3]
    if (method === "GET") return Response.json({ result: all })
    const sent = JSON.parse(body) as PolicyBody
    if (method === "POST") all.push({ ...sent, id: `id-${all.length}` })
    const old = all.find((one) => one.id === id)
    if (old) Object.assign(old, sent)
    // A field of its own, which nobody sent.
    for (const one of all) Object.assign(one.filters, { zones: ["x"] })
    return Response.json({ success: true, result: { id: "new" } })
  })
  const wrote = () => asked.filter(({ method }) => method !== "GET")
  return { all, wrote }
}

const bodyOf = ({ body }: Asked): PolicyBody => JSON.parse(body)

describe("relay alerts", () => {
  test("creates the two alerts, with the query that Terraform would use", async () => {
    standIn()
    const { wrote } = keeping()
    expect(await alerts.run(at)).toBe(0)
    const [errors, late] = wrote().map(bodyOf)
    expect(wrote().map(({ method }) => method)).toEqual(["POST", "POST"])
    const logs = `SELECT COUNT(*) AS value FROM logs.workersLogs WHERE accountTag = '${ACCOUNT}' AND scriptName = 'acme-relay' AND logType = 'cf-worker'`
    expect(errors).toMatchObject({
      name: "acme-relay-errors",
      ...{ alert_type: "custom_analytics", enabled: true },
      mechanisms: { email: [{ id: EMAIL }] },
      filters: {
        source: ["sql_api"],
        selectors: [
          `${logs} AND timestamp >= NOW() - INTERVAL '5' MINUTE AND level = 'error' AND error != 'Durable Object reset because its code was updated.'`,
        ],
        alert_trigger_preferences: ["threshold"],
        alert_trigger_preferences_operator: [">"],
        alert_trigger_preferences_value: ["0"],
        alert_trigger_preferences_short_window: ["5m"],
        execution_interval: ["1m"],
      },
    })
    expect(late?.name).toBe("acme-relay-delivery-late")
    expect(late?.filters.selectors).toEqual([
      `${logs} AND timestamp >= NOW() - INTERVAL '10' MINUTE AND attributes['ev'] = 'outbox-late'`,
    ])
    expect(terminal.out).toBe(
      "acme-relay-errors: created\nacme-relay-delivery-late: created\n",
    )
  })

  test("run again, creates no other and writes nothing", async () => {
    standIn()
    const { all, wrote } = keeping()
    await alerts.run(at)
    await alerts.run([])
    await alerts.run(at)
    expect(all).toHaveLength(2)
    expect(wrote()).toHaveLength(2)
    expect(terminal.out).toContain("acme-relay-errors: already up to date")
  })

  test("updates what changed, and keeps what was turned on in the dashboard", async () => {
    standIn()
    const { all, wrote } = keeping()
    await alerts.run(at)
    const [errors] = all
    if (!errors) throw new Error("nothing was created")
    errors.enabled = false
    errors.mechanisms.webhooks = [{ id: "hook" }]
    await alerts.run([])
    expect(wrote().slice(2)).toEqual([
      expect.objectContaining({
        ...{ method: "PUT", path: "alerting/v3/policies/id-0" },
      }),
    ])
    expect(errors).toMatchObject({
      enabled: true,
      mechanisms: { webhooks: [{ id: "hook" }], email: [{ id: EMAIL }] },
    })
    await alerts.run(["--email", "other@acme.com"])
    expect(all.map(({ mechanisms }) => mechanisms.email)).toEqual([
      ...[[{ id: "other@acme.com" }], [{ id: "other@acme.com" }]],
    ])
  })

  test("accepts a webhook from the dashboard in place of the e-mail", async () => {
    standIn()
    const { all, wrote } = keeping()
    await alerts.run(at)
    for (const one of all) {
      one.enabled = false
      one.mechanisms = { webhooks: [{ id: "hook" }] }
    }
    expect(await alerts.run([])).toBe(0)
    expect(wrote().slice(2)).toHaveLength(2)
    for (const { enabled, mechanisms } of all) {
      expect(enabled).toBe(true)
      expect(mechanisms).toEqual({ webhooks: [{ id: "hook" }] })
    }
  })

  test("leaves what belongs to Terraform alone, and says so", async () => {
    standIn()
    const theirs = (name: string): Policy => ({
      ...{ id: name, name, description: "Terraform: the relay module" },
      ...{ alert_type: "custom_analytics", enabled: true },
      ...{ filters: {}, mechanisms: { email: [{ id: "infra@acme.com" }] } },
    })
    const { wrote } = keeping([
      theirs("acme-relay-errors"),
      theirs("other-relay-delivery-late"),
    ])
    expect(await alerts.run(at)).toBe(0)
    expect(terminal.out).toMatch(/acme-relay-errors: .*Terraform/)
    expect(wrote().map((one) => bodyOf(one).name)).toEqual([
      "acme-relay-delivery-late",
    ])
  })

  test("creates the same two as the Terraform module", () => {
    const module = join(import.meta.dirname, "../../../../terraform/alerts.tf")
    const theirs = readFileSync(module, "utf8").matchAll(
      /([\w-]+) = \{\s+minutes = (\d+)\s+when += "(.+)"/g,
    )
    const ours = wantedFor({ account: ACCOUNT, script: "acme-relay" }).map(
      ({ name, filters }) => {
        const [query = ""] = filters.selectors ?? []
        const [, minutes, when] =
          /INTERVAL '(\d+)' MINUTE AND (.+)$/.exec(query) ?? []
        return [name.replace("acme-relay-", ""), minutes, when]
      },
    )
    expect(ours).toEqual([...theirs].map((found) => found.slice(1)))
    expect(ours).toHaveLength(2)
  })

  test("also takes the e-mail from the environment", async () => {
    standIn()
    vi.stubEnv("ALERT_EMAIL", "ci@acme.com")
    const { all } = keeping()
    await alerts.run([])
    expect(all[0]?.mechanisms.email).toEqual([{ id: "ci@acme.com" }])
  })
})

describe("what stops an alert", () => {
  test("nobody to get it", async () => {
    standIn()
    vi.stubEnv("ALERT_EMAIL", "")
    const { wrote } = keeping()
    await expect(alerts.run([])).rejects.toThrow("--email")
    expect(wrote()).toEqual([])
  })

  test("an address that is not an e-mail", async () => {
    standIn()
    const { wrote } = keeping()
    await expect(alerts.run(["--email", "team"])).rejects.toMatchObject({
      ...{ exit: 2, message: expect.stringContaining('"team"') },
    })
    expect(wrote()).toEqual([])
  })

  test.for<[status: number, code: number]>([
    [403, 10000],
    [400, 17203],
  ])("a token without the permissions (%i, %i)", async ([status, code]) => {
    standIn()
    cloudflare(() =>
      Response.json({ errors: [{ code, message: "no" }] }, { status }),
    )
    await expect(alerts.run(at)).rejects.toThrow(
      /Notifications Edit and Workers Observability Read/,
    )
  })

  test("a token with a line break in the middle, which the message does not show", async () => {
    standIn()
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "first-half\nsecond-half")
    const said = String(await alerts.run(at).catch((e: Error) => e))
    expect(said).toContain("a line break")
    expect(said).not.toContain("-half")
  })

  test("a refusal by Cloudflare, printed as it came but without the token", async () => {
    standIn()
    cloudflare(() => new Response(`see ${TOKEN}`, { status: 422 }))
    await expect(alerts.run(at)).rejects.toThrow("(422): see …")
  })
})
