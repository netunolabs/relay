import { Problem } from "./problem.ts"

const [MAJOR, MINOR] = [22, 19] as const
export const OLDEST_NODE = `${MAJOR}.${MINOR}`

/** Throws on a Node that Miniflare does not load on: its own error does not name the cause. */
export function needNode(version: string): void {
  const [major = 0, minor = 0] = version.split(".").map(Number)
  if (major > MAJOR || (major === MAJOR && minor >= MINOR)) return
  throw new Problem(
    `\`relay start\` needs Node ${OLDEST_NODE} or newer, and this is ${version}`,
  )
}
