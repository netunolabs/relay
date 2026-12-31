import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, vi } from "vitest"
import { type Saved, save, savedIn } from "../../src/cloud/saved.ts"
import { afterDeploy } from "../../src/cloud/swap.ts"
import { main } from "../../src/main.ts"
import { temporary } from "../temporary.ts"
import { terminal } from "./cloudflare.ts"

/** A folder to run the commands from. Without a `url`, none of them uses the network. */
export function folder(config?: object): string {
  const root = temporary()
  vi.spyOn(process, "cwd").mockReturnValue(root)
  if (config)
    writeFileSync(
      join(root, "netuno-relay.json"),
      JSON.stringify({ name: "acme-relay", ...config }),
    )
  return root
}

/** Runs a command and returns only what that command said. */
export async function relay(...args: string[]) {
  Object.assign(terminal, { out: "", err: "" })
  const code = await main(args)
  return { code, ...terminal }
}

export const fileOf = (root: string) => join(root, ".relay/cloud.json")
export const textOf = (root: string) => readFileSync(fileOf(root), "utf8")

export function savedOf(root: string): Saved {
  const saved = savedIn(root)
  if (!saved) throw new Error("the folder has no keys")
  return saved
}

export const kidsOf = (root: string) =>
  savedOf(root).keys.flatMap((key) => key?.jwk.kid ?? [])

/** What a deploy of this folder to this URL would leave written in it. */
export function deployed(root: string, url: string) {
  const saved = savedOf(root)
  const live = saved.keys.flatMap((key) => key?.jwk ?? [])
  save(root, { ...afterDeploy(saved, live), url })
}

function secretsOf(root: string): string[] {
  const { keys, dropped, smoke, secret, callbackSecret } = savedOf(root)
  const privates = [...keys.map((key) => key?.jwk), ...dropped, smoke]
  return [secret, callbackSecret, ...privates.flatMap((jwk) => jwk?.d ?? [])]
}

export const expectNoSecret = (root: string, text: string) => {
  for (const secret of secretsOf(root)) expect(text).not.toContain(secret)
}
