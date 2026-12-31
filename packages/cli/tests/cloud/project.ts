import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, vi } from "vitest"
import { runDeploy } from "../../src/cloud/deploy.ts"
import { newSaved } from "../../src/cloud/keys.ts"
import { save } from "../../src/cloud/saved.ts"
import type { Answer } from "../../src/cloud/smoke/steady.ts"
import type { SmokeOptions } from "../../src/cloud/smoke.ts"
import type { RelayConfig } from "../../src/config.ts"
import { temporary } from "../temporary.ts"
import { type Act, callIn, installWrangler } from "./fake-wrangler.ts"
import { knows, net } from "./net.ts"

export const HOME = "https://acme-relay.acme.workers.dev"
export const DOMAIN = "https://relay.acme.com"
export const least: RelayConfig = { name: "acme-relay" }

export const healthz = (version: string, more = {}): Answer => ({
  ...{ status: 200, location: "" },
  body: JSON.stringify({
    ...{ ok: true, version, release: "0.1.0", mode: "embedded", flaw: null },
    ...more,
  }),
})

/** What you hear from a URL that does not exist. */
export const nobody = (): never => {
  throw new Error("getaddrinfo ENOTFOUND")
}

interface Setup {
  config?: RelayConfig
  act?: Act
  env?: Record<string, string>
  /** With no keys in the folder. */
  bare?: boolean
  /** What the URL answers to each question, with the version that wrangler got. */
  answer?: (tag: string, times: number) => Answer
}

/** A folder that is ready to deploy, with the fake wrangler installed in it. */
export async function project(setup: Setup = {}) {
  const { config = least, act = { targets: [HOME] }, env = {}, bare } = setup
  const root = temporary()
  const scratch = join(root, "tmp")
  mkdirSync(scratch)
  vi.stubEnv("TMPDIR", scratch)
  // If a mistake ever called the real wrangler, it would not find the login of whoever runs this.
  vi.stubEnv("HOME", scratch)
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "made-up")
  writeFileSync(join(root, "netuno-relay.json"), JSON.stringify(config))
  if (!bare) save(root, await newSaved())
  installWrangler(root, act)
  let times = 0
  const asked: string[] = []
  const tag = () => {
    const { args = [] } = callIn(root) ?? {}
    return args[args.indexOf("--tag") + 1] ?? "the one before"
  }
  net.ask = (url) => {
    asked.push(url)
    return setup.answer ? setup.answer(tag(), ++times) : healthz(tag())
  }
  net.known = knows()
  net.asked = []
  const smoked: SmokeOptions[] = []
  net.smoke = async (options) => {
    smoked.push(options as SmokeOptions)
    return true
  }
  const place = { root, env, places: [root], patience: 0 }
  const deploy = (flags: Parameters<typeof runDeploy>[0] = {}) =>
    runDeploy(flags, place)
  return { root, scratch, place, deploy, asked, smoked }
}

type Project = Awaited<ReturnType<typeof project>>

/** It failed before wrangler ran, and left no secret behind. */
export async function expectStopped(
  { deploy, root, scratch }: Project,
  why: RegExp,
) {
  await expect(deploy()).rejects.toThrow(why)
  expect(callIn(root)).toBeNull()
  expect(readdirSync(scratch)).toEqual([])
}
