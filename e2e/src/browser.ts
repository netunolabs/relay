import { browse, scenariosFor } from "./browser/run.ts"
import { modeNow } from "./mode.ts"
import { startLocalSite } from "./site.ts"

const chosen = scenariosFor(process.argv.slice(2))
const port = Number(process.env.PORT ?? 8800)
const site = await startLocalSite(port, { mode: modeNow() })
const say = (line: string) => process.stdout.write(`${line}\n`)
try {
  const { exit } = await browse(site, chosen, { say })
  process.exitCode = exit
} finally {
  await site.stop()
}
process.exit()
