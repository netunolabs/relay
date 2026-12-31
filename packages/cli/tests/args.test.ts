import { describe, expect, test } from "vitest"
import { helpOf, readArgs, text, toggle } from "../src/args.ts"

const flags = {
  port: text("<number>", "The port"),
  fast: toggle("No waiting"),
}

describe("the arguments of a command", () => {
  test("take their value after a space or an equals sign", () => {
    for (const args of [
      ["--port", "80", "--fast"],
      ["--port=80", "--fast"],
    ])
      expect(readArgs(args, flags).values).toEqual({ port: "80", fast: true })
  })

  test("set apart what came without a name", () => {
    const { rest } = readArgs(["room", "--fast"], flags, { most: 1 })
    expect(rest).toEqual(["room"])
  })

  test.for<[args: string[], why: string]>([
    [["--prot", "80"], "unknown option --prot"],
    [["--toString"], "unknown option --toString"],
    [["-p", "80"], "unknown option -p"],
    [["--port"], "missing value for --port"],
    [["--port="], "missing value for --port"],
    [["--port", "--fast"], "missing value for --port"],
    [["--fast=yes"], "--fast takes no value"],
    [["room"], 'unexpected argument "room"'],
  ])("are refused: %j", ([args, why]) => {
    expect(() => readArgs(args, flags)).toThrow(why)
  })

  test("all show up in the help", () => {
    const help = helpOf("Start", "relay start", flags)
    expect(help).toMatch(/--port <number>\s+The port/)
    expect(help).toMatch(/--fast\s+No waiting/)
  })
})
