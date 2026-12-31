import { api } from "./outside/api.ts"
import { deploy } from "./outside/deploy.ts"
import { example } from "./outside/example.ts"
import { inspect } from "./outside/inspect.ts"
import { inspectApi } from "./outside/inspect-api.ts"
import { Place } from "./outside/place.ts"
import { template } from "./outside/template.ts"
import { perform, verdict, type Work } from "./perform.ts"

const say = (line: string) => process.stdout.write(`${line}\n`)
const began = performance.now()

const place = new Place()
// A second signal waits for the same cleanup.
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(name, () => {
    place
      .clear()
      .catch(console.error)
      .finally(() => process.exit(130))
  })

const WORKS = {
  react: ["the React example", example(place)],
  inspect: ["the inspect screen", inspect(place)],
  "inspect-api": ["the inspect screen in api mode", inspectApi(place)],
  api: ["the API in Node", api(place)],
  deploy: ["from start to deploy", deploy(place)],
  template: ["the project of the deploy button", template(place)],
} satisfies Record<string, [string, Work]>

const [only] = process.argv.slice(2)
const works = Object.entries(WORKS)
  .filter(([name]) => !only || name === only)
  .map(([, work]) => work)

let exit = 1
try {
  if (!works.length)
    throw new Error(
      `there is no proof "${only}". Available: ${Object.keys(WORKS).join(", ")}`,
    )
  const outcomes = await perform(works, say)
  exit = verdict(outcomes, say)
} finally {
  await place.clear()
}
say(`[outside] ${((performance.now() - began) / 1000).toFixed(1)} s`)
process.exit(exit)
