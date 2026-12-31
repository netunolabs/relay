import type { Known } from "../../src/cloud/catch-up.ts"

/** A relay that accepts these keys. */
export const knows = (...kids: string[]): Known => ({
  ...{ is: "known", kids, url: null },
})

/** What the URL, the smoke test and the door answer in a test, which mocks the three modules. */
export const net = {
  ask: (_: string): unknown => null,
  smoke: async (_: unknown): Promise<boolean> => true,
  /** What it says of the keys it accepts. With none, there is no reason to stop a deploy. */
  known: knows(),
  /** The URLs that were asked about the keys. */
  asked: [] as string[],
}

type Original = () => Promise<object>

export const steady = async (original: Original) => ({
  ...(await original()),
  askFresh: async (url: string) => net.ask(url),
})

export const smoke = () => ({
  smoke: (options: unknown) => net.smoke(options),
})

export const catchUp = async (original: Original) => ({
  ...(await original()),
  askKeys: async (url: string) => {
    net.asked.push(url)
    return net.known
  },
})
