import type { Mode } from "@netunolabs/relay/config"
import { walk } from "../../packages/cli/src/cloud/smoke/walk.ts"
import { startLocal } from "./local-backstage.ts"
import { modesNow } from "./mode.ts"
import { type Outcome, perform, verdict, worstOf } from "./perform.ts"
import { freeFrom } from "./ports.ts"
import { localRig } from "./scenarios/rig.ts"
import { scenarios } from "./scenarios.ts"
import { startStack } from "./stack.ts"

const base = Number(process.env.PORT ?? 8810)
const asked = process.argv.slice(2)
const names = asked.filter((name) => name !== "smoke")
const say = (line: string) => process.stdout.write(`${line}\n`)

/** The relay alone, with no API: first as a deploy leaves it, and then with `DEBUG`. */
async function smokes(mode: Mode): Promise<Outcome[]> {
  const stack = await startStack(await freeFrom(base), { mode })
  // With a config, a relay that refuses the test rooms fails. The version changes on each restart.
  const target = () => ({ ...stack, config: {} })
  try {
    return await perform(
      [
        ["smoke", (step) => walk(target(), step)],
        [
          "smoke, with DEBUG",
          async (step) => {
            await stack.restart({ vars: { DEBUG: "1" } })
            await walk(target(), step)
          },
        ],
      ],
      say,
    )
  } finally {
    await stack.stop()
  }
}

async function plays(mode: Mode): Promise<Outcome[]> {
  const local = await startLocal(await freeFrom(base), { mode })
  const { stack, backstage, stop } = local
  try {
    return await perform(scenarios(backstage, names, localRig(stack)), say)
  } finally {
    await stop()
  }
}

/** Everything that was asked for, in one mode, and its report. */
async function rehearse(mode: Mode) {
  const began = performance.now()
  say(`\n${mode}`)
  const isAll = !asked.length
  const outcomes = [
    ...(isAll || asked.includes("smoke") ? await smokes(mode) : []),
    ...(isAll || names.length ? await plays(mode) : []),
  ]
  const exit = verdict(outcomes, (line) => say(`${mode}, ${line}`))
  return { mode, exit, seconds: Math.round((performance.now() - began) / 1e3) }
}

const reports: Awaited<ReturnType<typeof rehearse>>[] = []
for (const mode of modesNow()) reports.push(await rehearse(mode))
const exit = worstOf(reports.map((report) => report.exit))
const times = reports.map(({ mode, seconds }) => `${mode} in ${seconds} s`)
say(`\n${exit ? "not everything passed" : "all passed"}: ${times.join(", ")}`)
process.exit(exit)
