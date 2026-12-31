import { parseEnv } from "node:util"
import { describe, expect, test, vi } from "vitest"
import { caughtUp } from "../../src/cloud/catch-up.ts"
import { learnIn } from "../../src/cloud/learn.ts"
import { type Saved, save } from "../../src/cloud/saved.ts"
import { currentOf, stepOf } from "../../src/cloud/swap.ts"
import { watchTerminal } from "./cloudflare.ts"
import { fakeRelay } from "./fake-relay.ts"
import {
  deployed,
  expectNoSecret,
  folder,
  kidsOf,
  relay,
  savedOf,
  textOf,
} from "./keys-folder.ts"

watchTerminal()

const MINUTE = 60_000

describe("a key swap", () => {
  /** A folder with the first key live, and the second one created. */
  async function swapping() {
    vi.useFakeTimers({ toFake: ["Date"] })
    const root = folder()
    await relay("keys")
    const { secret } = savedOf(root)
    const { url, knows } = await fakeRelay({ kids: [], secret })
    const deploy = () => {
      deployed(root, url)
      knows.kids = kidsOf(root)
    }
    deploy()
    const { code, out } = await relay("keys", "add")
    expect(code).toBe(0)
    const [old = "", fresh = ""] = kidsOf(root)
    const wait = (minutes: number) =>
      vi.setSystemTime(Date.now() + minutes * MINUTE)
    const shown = async () => {
      const { RELAY_TICKET_KEY = "" } = parseEnv(
        (await relay("keys", "show")).out,
      )
      return JSON.parse(RELAY_TICKET_KEY).kid as string
    }
    return { root, old, fresh, wait, shown, out, deploy }
  }

  test("moves one step at a time, and the folder says which one it is at", async () => {
    const { root, old, fresh, wait, shown, out, deploy } = await swapping()
    expect(out).toContain("step 1 of 3")
    expect(out).toContain("relay deploy")
    expect(await shown()).toBe(old)
    const refused = async (why: string) => {
      const { code, err } = await relay("keys", "drop", old)
      expect(code).toBe(1)
      expect(err).toContain(why)
      expect(kidsOf(root)).toEqual([old, fresh])
    }
    await refused("does not know the new one yet")

    deploy()
    expect((await relay("keys")).out).toContain("in 10 minutes")
    expect(await shown()).toBe(old)
    await refused("not every room accepts the new one yet")

    wait(10)
    expect((await relay("keys")).out).toContain("step 2 of 3")
    await refused("the app still signs with it")
    expect(await shown()).toBe(fresh)

    expect((await relay("keys")).out).toContain("In 75 minutes")
    wait(74)
    await refused("wait 1 minute more")
    // Showing it again does not start the wait over.
    expect(await shown()).toBe(fresh)
    wait(1)
    expect((await relay("keys")).out).toContain(`relay keys drop ${old}`)

    expect((await relay("keys", "drop", old)).code).toBe(0)
    expect(kidsOf(root)).toEqual([fresh])
    // Until the deploy, the live relay still accepts the old one.
    expect((await relay("keys")).out).toContain(old)
    deploy()
    const { out: done } = await relay("keys")
    expect(done).not.toContain(old)
    expect(done).toContain("No key swap under way")
  })

  test("does not start while another one is under way", async () => {
    const { root, old, fresh } = await swapping()
    const { code, err } = await relay("keys", "add")
    expect(code).toBe(1)
    expect(err).toContain("a key swap is already under way")
    expect(kidsOf(root)).toEqual([old, fresh])
  })

  test("drops a leaked key now, with --force, and asks for an immediate deploy", async () => {
    const { root, old, fresh, shown } = await swapping()
    const { code, out } = await relay("keys", "drop", old, "--force")
    expect(code).toBe(0)
    expect(out).toContain("--immediate")
    expect(out).toContain("relay keys show")
    expect(kidsOf(root)).toEqual([fresh])
    expect(await shown()).toBe(fresh)
  })

  test("can be given up without --force while the app has not seen the new key", async () => {
    const { root, old, fresh } = await swapping()
    const { code, out } = await relay("keys", "drop", fresh)
    expect(code).toBe(0)
    // It was never deployed: there is nothing to take down.
    expect(out).not.toContain("relay deploy")
    expect(kidsOf(root)).toEqual([old])
  })

  test("asks for --force once the app may have the new key", async () => {
    const { root, old, fresh, wait, shown, deploy } = await swapping()
    deploy()
    wait(10)
    await shown()
    const { code, err } = await relay("keys", "drop", fresh)
    expect(code).toBe(1)
    expect(err).toContain("the app may be signing with it")
    await relay("keys", "drop", fresh, "--force")
    expect(kidsOf(root)).toEqual([old])
  })

  test("cannot drop the only key, not even with --force", async () => {
    const root = folder()
    await relay("keys")
    const [only = ""] = kidsOf(root)
    const { code, err } = await relay("keys", "drop", only, "--force")
    expect(code).toBe(1)
    expect(err).toContain("is the only key")
    expect(kidsOf(root)).toEqual([only])
  })

  test("answers an unknown kid with the known ones", async () => {
    const { old, fresh } = await swapping()
    const { code, err } = await relay("keys", "drop", "k9")
    expect(code).toBe(1)
    expect(err).toContain(`${old}, ${fresh}, smoke`)
  })

  test("shows no secret in any step but show", async () => {
    const { root, old, out, deploy } = await swapping()
    expectNoSecret(root, out)
    deploy()
    for (const args of [["keys"], ["keys", "drop", old, "--force"]]) {
      const said = await relay(...args)
      expectNoSecret(root, said.out + said.err)
    }
  })
})

describe("a smoke key that leaked", () => {
  const drop = (...args: string[]) => relay("keys", "drop", "smoke", ...args)
  /** The keys that the CI gives to the deploy, and the one that signs its smoke test. */
  async function ofCi() {
    const { TICKET_PUBLIC_KEYS = "", SMOKE_KEY = "" } = parseEnv(
      (await relay("keys", "show", "--ci")).out,
    )
    const { keys } = JSON.parse(TICKET_PUBLIC_KEYS)
    return { keys, smoke: JSON.parse(SMOKE_KEY) }
  }

  test("gives its place to one with another name, and the key of the app stays", async () => {
    const root = folder()
    await relay("keys")
    const before = savedOf(root)
    const { url, knows } = await fakeRelay({ kids: [], secret: before.secret })
    deployed(root, url)
    knows.kids = [...kidsOf(root), "smoke"]
    const { code, out } = await drop()
    expect(code).toBe(0)
    const { keys, smoke } = await ofCi()
    expect(smoke.kid).toMatch(/^smoke-\d{4}-\d\d-\d\d-\w+$/)
    expect(smoke.x).not.toBe(before.smoke.x)
    expect(keys.map(({ kid }: { kid: string }) => kid)).toEqual([
      ...[kidsOf(root)[0], smoke.kid],
    ])
    expect(keys.at(-1)).toMatchObject({ x: smoke.x, kinds: ["test"] })
    expect(savedOf(root).keys[0].jwk).toEqual(before.keys[0].jwk)
    expect(out).toContain(smoke.kid)
    expect(out).toContain("keys show --ci")
    expect(out).not.toContain("your app's server")
    expectNoSecret(root, out)
    // Until a deploy, whoever has the old one still opens a test room.
    expect((await relay("keys")).out).toContain("may still accept smoke")
    knows.kids = keys.map(({ kid }: { kid: string }) => kid)
    expect((await relay("keys")).out).toContain("No key swap under way")
    expect(savedOf(root).dropped).toEqual([])
  })

  test("can be replaced again, and in the middle of a key swap", async () => {
    folder()
    await relay("keys")
    const { smoke: first } = await ofCi()
    await relay("keys", "add")
    expect((await drop()).out).toContain("may still accept smoke")
    const { smoke: second } = await ofCi()
    const { code, out } = await relay("keys", "drop", second.kid)
    expect(code).toBe(0)
    expect(out).toContain(`may still accept smoke, ${second.kid}`)
    expect(out).toContain("step 1 of 3")
    const { keys, smoke } = await ofCi()
    expect(keys).toHaveLength(3)
    expect([first.kid, second.kid]).not.toContain(smoke.kid)
  })
})

describe("a deploy from somewhere else, like the CI", () => {
  async function swapped(): Promise<Saved> {
    const root = folder()
    await relay("keys")
    await relay("keys", "add")
    const saved = savedOf(root)
    const [old] = saved.keys
    return { ...saved, dropped: [{ ...old.jwk, kid: "old-one" }] }
  }
  const kidsIn = ({ keys }: Saved) => keys.map((key) => `${key?.jwk.kid}`)

  test("teaches the folder which keys the relay accepts", async () => {
    const saved = await swapped()
    const learned = caughtUp(saved, kidsIn(saved), 5)
    expect(learned.keys.map((key) => key?.landed)).toEqual([5, 5])
    expect(learned.dropped).toEqual([])
    const later = caughtUp(learned, kidsIn(saved), 9)
    expect(later.keys.map((key) => key?.landed)).toEqual([5, 5])
  })

  test("that rolls the new key back gives the old one back to the app", async () => {
    const { keys, ...rest } = await swapped()
    const [old, fresh] = keys
    if (!fresh) throw new Error("the new key is missing")
    const switched: Saved = {
      ...rest,
      keys: [
        { ...old, landed: 1 },
        { ...fresh, landed: 2, shown: 3 },
      ],
    }
    expect(currentOf(switched)).toBe(switched.keys[1])
    const learned = caughtUp(switched, [`${old.jwk.kid}`, "old-one"])
    expect(learned.keys).toEqual([{ ...old, landed: 1 }, { jwk: fresh.jwk }])
    expect(learned.dropped).toEqual(switched.dropped)
    expect(currentOf(learned)).toBe(learned.keys[0])
    expect(stepOf(learned)).toEqual({ at: "deploy" })
  })
})

describe("with a live relay", () => {
  /** A folder in the middle of a swap, and a relay deployed from somewhere else. */
  async function live() {
    const root = folder()
    await relay("keys")
    await relay("keys", "add")
    const saved = savedOf(root)
    const [old = "", fresh = ""] = kidsOf(root)
    const on = await fakeRelay({ kids: [old, "smoke"], secret: saved.secret })
    save(root, { ...saved, url: on.url })
    return { root, old, fresh, ...on }
  }
  const kidShown = async () => {
    const { out } = await relay("keys", "show")
    return JSON.parse(parseEnv(out).RELAY_TICKET_KEY ?? "").kid
  }

  test("a swap done by the CI moves on, without a deploy from this folder", async () => {
    const { root, old, fresh, knows } = await live()
    expect((await relay("keys")).out).toContain("deploy the new one")
    knows.kids = [old, fresh, "smoke"]
    vi.useFakeTimers({ toFake: ["Date"] })
    expect((await relay("keys")).out).toContain("in 10 minutes")
    expect(await kidShown()).toBe(old)
    vi.setSystemTime(Date.now() + 10 * MINUTE)
    expect(await kidShown()).toBe(fresh)
    vi.setSystemTime(Date.now() + 75 * MINUTE)
    expect((await relay("keys", "drop", old)).code).toBe(0)
    expect(savedOf(root).dropped).toHaveLength(1)
    knows.kids = [fresh, "smoke"]
    expect((await relay("keys")).out).toContain("No key swap under way")
    expect(savedOf(root).dropped).toEqual([])
  })

  test.for<[what: string, change: object, why: string]>([
    ["a wrong clock", { ahead: 180_000 }, "3 minutes behind"],
    ["other secrets live", { secret: "x".repeat(43) }, "bring the .relay"],
  ])(
    "with %s, nothing that the folder knows is lost",
    async ([, change, why]) => {
      const { root, old, fresh, knows } = await live()
      knows.kids = [old, fresh]
      await relay("keys")
      await relay("keys", "drop", old, "--force")
      const before = textOf(root)
      expect(savedOf(root).dropped).toHaveLength(1)
      Object.assign(knows, change)
      const { out } = await relay("keys")
      expect(out).toContain(why)
      expect(out).toContain(`may still accept ${old}`)
      expect((await relay("keys", "show")).err).toContain(why)
      expect(textOf(root)).toBe(before)
    },
  )

  test("what another command saved during the question stays", async () => {
    const { root, knows } = await live()
    const [old] = savedOf(root).keys
    const url = "https://other.acme.workers.dev"
    knows.answer = () => {
      save(root, { ...savedOf(root), keys: [old], url })
      return Response.json({ keys: [old.jwk.kid], url: null })
    }
    await relay("keys")
    const { keys, url: kept } = savedOf(root)
    expect(keys).toEqual([{ jwk: old.jwk, landed: expect.any(Number) }])
    expect(kept).toBe(url)
  })

  test("asks where the last deploy left it and, with nothing there, at the url of the config", async () => {
    const { root, url, knows } = await live()
    const { url: other } = await fakeRelay({ ...knows, kids: [] })
    expect(await learnIn(root, { url: other })).toMatchObject({ url })
    save(root, { ...savedOf(root), url: "http://127.0.0.1:9" })
    expect(await learnIn(root, { url: other })).toMatchObject({
      ...{ url: other, known: { is: "known", kids: [] } },
    })
  })

  test("without knowing where it is, does not claim to know what is live", async () => {
    const root = folder()
    await relay("keys")
    const lost = /does not know the URL of the relay.*`url`.*netuno-relay\.json/
    expect((await relay("keys")).out).toMatch(lost)
    await relay("keys", "add")
    const [old = ""] = kidsOf(root)
    expect((await relay("keys")).out).toMatch(lost)
    expect((await relay("keys", "show")).err).toMatch(lost)
    const { code, err } = await relay("keys", "drop", old)
    expect(code).toBe(1)
    expect(err).toMatch(lost)
    expect(err).not.toContain("does not know the new one yet")
    expect((await relay("keys", "drop", old, "--force")).out).toMatch(lost)
  })

  test("without knowing that, remembers a new key it dropped, which the CI may have deployed", async () => {
    const root = folder()
    await relay("keys")
    await relay("keys", "add")
    const [old, fresh = ""] = kidsOf(root)
    const { code, out } = await relay("keys", "drop", fresh)
    expect(code).toBe(0)
    expect(out).toContain(`may still accept ${fresh}`)
    expect(kidsOf(root)).toEqual([old])
    expect(savedOf(root).dropped).toMatchObject([{ kid: fresh }])
  })
})
