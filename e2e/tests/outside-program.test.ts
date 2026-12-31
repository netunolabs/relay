import assert from "node:assert/strict"
import { test } from "node:test"
import { Program } from "../src/outside/program.ts"
import { until } from "../src/watch.ts"

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test("whatever outlives the first process ends too, even deaf to SIGTERM", async (t) => {
  // It is born deaf: what the first process ignores, the ones it starts ignore too.
  const deaf = "trap '' TERM; while :; do sleep 0.05; done & echo \"pid $!\""
  const program = new Program(["sh", "-c", deaf], {
    ...{ cwd: ".", env: process.env },
  })
  // Left alive by a failure, it would hold the runner open.
  t.after(() => program.signal("SIGKILL"))
  const [, pid] = await program.says(/pid (\d+)/)
  assert.equal(await program.exit, 0)
  assert.equal(isAlive(Number(pid)), true)
  await program.end(200)
  await until(() => !isAlive(Number(pid)), "the death of the one that is deaf")
})
