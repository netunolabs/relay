import { expect, test, vi } from "vitest"

test("only an app that edits the doc needs yjs", async () => {
  vi.doMock("yjs", () => {
    throw new Error("yjs is not installed")
  })
  await expect(import("../src/index.ts")).resolves.toHaveProperty("Relay")
  await expect(import("../src/doc.ts")).rejects.toThrow()
})
