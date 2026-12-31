import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, vi } from "vitest"
import type { RelayConfig } from "../../src/config.ts"
import { temporary } from "../temporary.ts"

export const ACCOUNT = "0123456789abcdef".repeat(2)
export const TOKEN = "an-invented-token"

/** What the commands wrote to the terminal. */
export const terminal = { out: "", err: "" }

/** Keeps what goes to the terminal, and undoes everything that a test faked. */
export function watchTerminal() {
  beforeEach(() => {
    Object.assign(terminal, { out: "", err: "" })
    vi.spyOn(process.stdout, "write").mockImplementation((piece) => {
      terminal.out += piece
      return true
    })
    vi.spyOn(console, "error").mockImplementation((line) => {
      terminal.err += `${line}\n`
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
}

/** Runs the commands in a folder with this config, with the account and the token in env. */
export function standIn(config: Partial<RelayConfig> = {}): string {
  const root = temporary()
  const all = { name: "acme-relay", url: "https://relay.acme.com", ...config }
  writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(all))
  vi.spyOn(process, "cwd").mockReturnValue(root)
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", ACCOUNT)
  vi.stubEnv("CLOUDFLARE_API_TOKEN", TOKEN)
  return root
}

/** Moves the clock forward until this ends. */
export async function hurried<T>(start: () => Promise<T>): Promise<T | Error> {
  vi.useFakeTimers()
  let isOver = false
  const work = start()
    .catch((e: Error) => e)
    .finally(() => {
      isOver = true
    })
  while (!isOver) await vi.advanceTimersByTimeAsync(1_000)
  return work
}

export interface Asked {
  method: string
  /** What comes after the account. */
  path: string
  body: string
}

/** The fake Cloudflare. Returns what it heard. */
export function cloudflare(answer: (asked: Asked) => Response): Asked[] {
  const all: Asked[] = []
  vi.stubGlobal("fetch", async (to: string, init: RequestInit = {}) => {
    const root = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/`
    expect(to.startsWith(root)).toBe(true)
    const { authorization } = init.headers as Record<string, string>
    expect(authorization).toBe(`Bearer ${TOKEN}`)
    const asked = {
      ...{ method: init.method ?? "GET", path: to.slice(root.length) },
      body: `${init.body ?? ""}`,
    }
    all.push(asked)
    return answer(asked)
  })
  return all
}
