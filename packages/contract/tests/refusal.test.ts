import { describe, expect, test } from "vitest"
import {
  CALL_STATUS,
  type CallRefusal,
  type EditRefusal,
  type OpenRefusal,
  type PostRefusal,
} from "../src/index.ts"

const names = Object.keys(CALL_STATUS) as CallRefusal[]
const withStatus = (wanted: (status: number) => boolean) =>
  names.filter((name) => wanted(CALL_STATUS[name])).sort()

describe("the status of a refusal", () => {
  // The type makes the list hold them all: with a new code missing here, it does not compile.
  test("exists for everything the room refuses, on a connection or through the API", () => {
    const refusals = {
      ...{ full: 1, day: 1, gap: 1, too_big: 1, shape: 1 },
      ...{ conflict: 1, clients: 1, malformed: 1, busy: 1 },
      ...{ unavailable: 1, limited: 1, not_found: 1, disabled: 1 },
    } satisfies Record<EditRefusal | PostRefusal | OpenRefusal, 1>
    for (const code of Object.keys(refusals)) expect(names).toContain(code)
  })

  test("is always an error, never mistaken for an answer", () => {
    expect(names.length).toBeGreaterThan(0)
    expect(withStatus((s) => s < 400 || s > 599)).toEqual([])
  })

  test("says what gets better on its own, and is worth repeating as it was", () => {
    expect(withStatus((s) => s === 429)).toEqual(["busy", "clients", "limited"])
    expect(withStatus((s) => s > 500)).toEqual(["incomplete", "unavailable"])
  })

  test("tells a missing setting apart from what passes on its own", () => {
    expect(withStatus((s) => s === 500)).toEqual(["misconfigured"])
  })

  test("for another version is not mistaken for a wrong signature", () => {
    expect(withStatus((s) => s === 426)).toEqual(["unsupported"])
  })

  test("tells an old permission apart from a wrong signature", () => {
    expect(withStatus((s) => s === 401)).toEqual(["unauthenticated"])
    expect(withStatus((s) => s === 403)).toEqual(["expired", "revoked"])
  })

  test("for a call that does not match the current state is a conflict", () => {
    expect(withStatus((s) => s === 409)).toEqual([
      ...["conflict", "disabled", "gap", "outdated"],
    ])
  })
})
