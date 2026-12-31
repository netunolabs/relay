import assert from "node:assert/strict"
import { after, describe, test } from "node:test"
import {
  answerTo,
  ticketFor,
} from "../../packages/cli/src/cloud/smoke/guest.ts"
import { freeFrom } from "../src/ports.ts"
import { quietEnv, startStack } from "../src/stack.ts"

describe("the environment of wrangler dev", () => {
  test("has only what it needs, and nothing that the Worker would read", () => {
    const shell = {
      ...{ PATH: "/bin", HOME: "/home", TMPDIR: undefined },
      ...{ PUBLIC_URL: "https://other.acme.com", INTERNAL_SECRET: "other" },
      ...{ CLOUDFLARE_API_TOKEN: "a-token", WRANGLER_SEND_METRICS: "true" },
    }
    assert.deepEqual(quietEnv(shell), {
      ...{ PATH: "/bin", HOME: "/home" },
      ...{ WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
    })
  })

  test("with a PUBLIC_URL in the shell, a ticket of this stack still opens the room", async () => {
    const { PUBLIC_URL: before } = process.env
    after(() => {
      if (before === undefined) delete process.env.PUBLIC_URL
      else process.env.PUBLIC_URL = before
    })
    process.env.PUBLIC_URL = "http://other.acme.com"
    const stack = await startStack(await freeFrom(8870), { mode: "none" })
    try {
      const room = `test:${crypto.randomUUID()}`
      const ticket = await ticketFor(stack, room, "ana")
      assert.equal(await answerTo(stack.url, room, ticket), null)
    } finally {
      await stack.stop()
    }
  })
})
