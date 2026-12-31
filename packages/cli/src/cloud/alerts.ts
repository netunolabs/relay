import { isDeepStrictEqual } from "node:util"
import { misuse, Problem } from "../problem.ts"
import {
  type Policies,
  type Policy,
  type PolicyBody,
  policiesFrom,
} from "./alerts/policies.ts"
import { MARK, wantedFor } from "./alerts/wanted.ts"
import { configHere } from "./stats/here.ts"

type Body = Omit<PolicyBody, "mechanisms">

const isOurs = ({ description }: Policy) => description?.includes(MARK) ?? false

/** Only what this CLI writes: Cloudflare also returns fields of its own. */
function hasAll(policy: Policy, wanted: PolicyBody): boolean {
  const { filters, mechanisms, ...rest } = wanted
  const plain = Object.entries(rest).every(
    ([field, value]) => policy[field as keyof typeof rest] === value,
  )
  const same = (["filters", "mechanisms"] as const).every((field) =>
    Object.entries({ filters, mechanisms }[field]).every(([name, value]) =>
      isDeepStrictEqual(policy[field]?.[name], value),
    ),
  )
  return plain && same
}

/** Makes an alert match what is wanted, and says what happened to it. */
async function settle(
  policies: Policies,
  found: Policy | undefined,
  wanted: Body,
  email: string | undefined,
): Promise<string> {
  if (found && !isOurs(found))
    return "already exists, and Terraform or the dashboard manages it: left as it is"
  // A webhook added in the dashboard stays.
  const mechanisms = {
    ...found?.mechanisms,
    ...(email ? { email: [{ id: email }] } : {}),
  }
  if (!Object.values(mechanisms).some((to) => to.length))
    throw new Problem(
      "nobody to alert: run `npx @netunolabs/relay alerts --email team@acme.com`, or put ALERT_EMAIL in the environment",
    )
  const body = { ...wanted, mechanisms }
  if (!found) {
    await policies.create(body)
    return "created"
  }
  if (hasAll(found, body)) return "already up to date"
  await policies.update(found.id, body)
  return "updated"
}

function emailFrom(asked: string | undefined): string | undefined {
  // A secret that does not exist reaches the CI as an empty string.
  const email = asked ?? (process.env.ALERT_EMAIL || undefined)
  if (email === undefined || /^[^\s@]+@[^\s@]+$/.test(email)) return email
  throw misuse(`"${email}" is not an e-mail: use one like team@acme.com`)
}

/** Creates or updates the two alerts of this folder's relay, without duplicates. */
export async function runAlerts(asked?: string): Promise<number> {
  const email = emailFrom(asked)
  const { name: script } = configHere()
  const [policies, account] = policiesFrom(process.env)
  const all = await policies.all()
  for (const wanted of wantedFor({ account, script })) {
    const same = all.filter(({ name }) => name === wanted.name)
    const found = same.find((one) => !isOurs(one)) ?? same[0]
    const how = await settle(policies, found, wanted, email)
    process.stdout.write(`${wanted.name}: ${how}\n`)
  }
  return 0
}
