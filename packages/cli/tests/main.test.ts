import { chmodSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { parseEnv } from "node:util"
import { verifyTicket } from "@netunolabs/relay-contract/ticket"
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import { keysIn, publicKeysOf } from "../src/local/keys.ts"
import { main } from "../src/main.ts"
import { temporary } from "./temporary.ts"

let out = ""
let err = ""
beforeEach(() => {
  out = ""
  err = ""
  vi.spyOn(process.stdout, "write").mockImplementation((piece) => {
    out += piece
    return true
  })
  vi.spyOn(console, "error").mockImplementation((line) => {
    err += `${line}\n`
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** A folder to run the commands from, with the keys of a `start`. */
async function started() {
  const root = temporary()
  vi.spyOn(process, "cwd").mockReturnValue(root)
  mkdirSync(join(root, ".relay"))
  return keysIn(join(root, ".relay"), "http://127.0.0.1:9000")
}

describe("the help", () => {
  test.for([[], ["--help"], ["-h"]])(
    "with %j, lists the commands",
    async (args) => {
      expect(await main(args)).toBe(0)
      const names = [
        ...["start", "inspect", "chaos", "ticket", "env"],
        ...["keys", "deploy", "smoke", "stats", "alerts"],
      ]
      for (const name of names) expect(out).toContain(`\n  ${name} `)
    },
  )

  test.for(["--version", "-v"])(
    "with %s, prints only the version",
    async (flag) => {
      expect(await main([flag])).toBe(0)
      expect(out).toMatch(/^\d+\.\d+\.\d+\n$/)
    },
  )

  test("of a command prints its options, without running it", async () => {
    expect(await main(["start", "--help"])).toBe(0)
    for (const flag of ["--port", "--api", "--agent", "--exec", "--reset"])
      expect(out).toContain(flag)
  })
})

describe("a wrong use", () => {
  test.for<[args: string[], why: string, help: string]>([
    [["strat"], 'unknown command "strat"', "relay --help"],
    [["toString"], 'unknown command "toString"', "relay --help"],
    [["start", "--prot"], "--prot", "relay start --help"],
    [["start", "--mode", "cloud"], "cloud", "relay start --help"],
    [["ticket"], "missing room", "relay ticket --help"],
    [["keys", "new"], '"new" is not add', "relay keys --help"],
    [["keys", "add", "k2"], 'unexpected argument "k2"', "relay keys --help"],
    [["keys", "drop"], "missing kid", "relay keys --help"],
    [["keys", "add", "--force"], "only works with drop", "relay keys --help"],
    [["keys", "--ci"], "only works with show", "relay keys --help"],
    [["deploy", "now"], 'unexpected argument "now"', "relay deploy --help"],
    [["deploy", "--tag"], "missing value for --tag", "relay deploy --help"],
    [["deploy", "--tag", "a b"], '"a b" is not valid', "relay deploy --help"],
  ])("%j exits with 2 and says where to read", async ([args, why, help]) => {
    expect(await main(args)).toBe(2)
    expect(err).toContain(why)
    expect(err).toContain(`See: npx @netunolabs/${help}`)
    expect(out).toBe("")
  })
})

describe("what stops a start", () => {
  test("an old Node is told which version it needs", async () => {
    const { versions } = process
    const old = { ...versions, node: "22.18.0" }
    vi.spyOn(process, "versions", "get").mockReturnValue(old)
    expect(await main(["start"])).toBe(1)
    expect(err).toContain("22.19")
  })

  test("a folder it cannot write to is one line, without the stack", async () => {
    const root = temporary()
    vi.spyOn(process, "cwd").mockReturnValue(root)
    chmodSync(root, 0o500)
    onTestFinished(() => chmodSync(root, 0o700))
    expect(await main(["start"])).toBe(1)
    expect(err).toMatch(/^relay: cannot write to .+\n$/)
  })
})

describe("relay env", () => {
  test("prints the four variables that the server SDK asks for", async () => {
    const { url, key, secret, callbackSecret } = await started()
    expect(await main(["env"])).toBe(0)
    expect(parseEnv(out)).toEqual({
      ...{ RELAY_URL: url, RELAY_TICKET_KEY: JSON.stringify(key) },
      RELAY_INTERNAL_SECRET: secret,
      RELAY_CALLBACK_SECRET: callbackSecret,
    })
  })

  test("without a start before, exits with 1 and says what to run", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(temporary())
    expect(await main(["env"])).toBe(1)
    expect(err).toContain("relay start")
    expect(out).toBe("")
  })
})

describe("relay ticket", () => {
  test("prints only the ticket, with the person and the options asked for", async () => {
    const keys = await started()
    const args = ["room", "--user", "ana", "--name", "Ana", "--level", "read"]
    expect(await main(["ticket", ...args])).toBe(0)
    const admitted = await verifyTicket(
      ...([out.trim(), publicKeysOf(keys), keys.url] as const),
    )
    expect(admitted).toMatchObject({
      ...{ sub: "user:ana", name: "Ana", room: "room", level: "read" },
    })
  })

  test.for<[args: string[], why: string]>([
    [["a room"], "`room`"],
    [["room", "--user", "ana m"], "`user`"],
    [["room", "--level", "admin"], "`level`"],
  ])("refuses %j and says what is invalid", async ([args, why]) => {
    await started()
    expect(await main(["ticket", ...args])).toBe(2)
    expect(err).toContain(why)
  })
})
