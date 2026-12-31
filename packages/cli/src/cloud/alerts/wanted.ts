import type { LogSource } from "../../inspect/cloud/queries.ts"
import type { PolicyBody } from "./policies.ts"

/** Says that the alert is from this CLI, which never changes the ones that Terraform wrote. */
export const MARK = "relay alerts"

interface Rule {
  /** The name of the alert, after the name of the Worker. */
  name: string
  minutes: number
  when: string
}

// The names and the queries are the same as in the Terraform module.
const RULES: Rule[] = [
  {
    name: "errors",
    minutes: 5,
    // A room that restarts in a deploy is logged as an error too, and nothing broke.
    when: "level = 'error' AND error != 'Durable Object reset because its code was updated.'",
  },
  {
    name: "delivery-late",
    minutes: 10,
    when: "attributes['ev'] = 'outbox-late'",
  },
]

const queryOf = ({ account, script }: LogSource, { minutes, when }: Rule) =>
  [
    "SELECT COUNT(*) AS value FROM logs.workersLogs",
    `WHERE accountTag = '${account}'`,
    `AND scriptName = '${script}' AND logType = 'cf-worker'`,
    `AND timestamp >= NOW() - INTERVAL '${minutes}' MINUTE AND ${when}`,
  ].join(" ")

/** The two alerts of a relay: any line that the query counts sends an e-mail. */
export const wantedFor = (
  source: LogSource,
): Omit<PolicyBody, "mechanisms">[] =>
  RULES.map((rule) => ({
    name: `${source.script}-${rule.name}`,
    description: `From \`${MARK}\`, which updates it and finds it by name: if you rename it, a new one is created`,
    alert_type: "custom_analytics",
    enabled: true,
    filters: {
      source: ["sql_api"],
      selectors: [queryOf(source, rule)],
      alert_trigger_preferences: ["threshold"],
      alert_trigger_preferences_operator: [">"],
      alert_trigger_preferences_value: ["0"],
      alert_trigger_preferences_short_window: [`${rule.minutes}m`],
      execution_interval: ["1m"],
    },
  }))
