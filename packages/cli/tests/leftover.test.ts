import { type ChildProcess, execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, onTestFinished, test, vi } from "vitest"
import { endLeftover, identityOf, noteRuntime } from "../src/local/leftover.ts"
import { until } from "./tab.ts"
import { temporary } from "./temporary.ts"

const isAlive = ({ exitCode, signalCode }: ChildProcess) =>
  exitCode === null && signalCode === null

/** A process that only waits, with the name you choose. */
async function sleeping(folder: string, name: string) {
  const path = join(folder, name)
  symlinkSync(process.execPath, path)
  const wait = ["-e", "setTimeout(() => {}, 60_000)"]
  const child = spawn(path, wait, { stdio: "ignore" })
  onTestFinished(() => void child.kill("SIGKILL"))
  await once(child, "spawn")
  return child
}

// In a sandbox that forbids `ps`, there is no way to recognize a process.
describe.skipIf(!identityOf(process.pid))("a leftover workerd", () => {
  test("of a killed start is stopped before the next one", async () => {
    const folder = temporary()
    const forget = noteRuntime(folder)
    onTestFinished(forget)
    const orphan = await sleeping(folder, "workerd")
    await until(() => existsSync(join(folder, "workerd.json")), "the note")
    endLeftover(folder)
    await until(() => !isAlive(orphan), "it dies")
  })

  test("is gone when the next start opens the rooms, even if it dies slowly", async () => {
    const folder = temporary()
    const orphan = await sleeping(folder, "workerd")
    const pid = Number(orphan.pid)
    const identity = identityOf(pid)
    writeFileSync(
      join(folder, "workerd.json"),
      JSON.stringify({ pid, identity }),
    )
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      execFile("sh", ["-c", `sleep 0.5; kill -9 ${pid}`])
      return true
    })
    onTestFinished(() => kill.mockRestore())
    endLeftover(folder)
    expect(kill).toHaveBeenCalledExactlyOnceWith(pid, "SIGKILL")
    expect(identityOf(pid)).not.toBe(identity)
  })

  test("is found even if the system was late to say what it runs", async () => {
    const folder = temporary()
    const [tools, asked] = [temporary(), join(folder, "asked")]
    const { PATH } = process.env
    const late = `[ -e "${asked}" ] && PATH="${PATH}" exec ps "$@"`
    const name = `touch "${asked}"; echo "Thu Jan  1 00:00:00 1970 [workerd]"`
    const lines = ["#!/bin/sh", late, name].join("\n")
    writeFileSync(join(tools, "ps"), lines, { mode: 0o755 })
    vi.stubEnv("PATH", `${tools}:${PATH}`)
    onTestFinished(() => void vi.unstubAllEnvs())
    onTestFinished(noteRuntime(folder))
    const orphan = await sleeping(folder, "workerd")
    await until(() => existsSync(join(folder, "workerd.json")), "the note")
    expect(existsSync(asked)).toBe(true)
    endLeftover(folder)
    await until(() => !isAlive(orphan), "it dies")
  })

  test("does not take down the process that got its pid", async () => {
    const folder = temporary()
    const other = await sleeping(folder, "other")
    const left = {
      pid: other.pid,
      identity: "Thu Jan  1 00:00:00 1970 workerd",
    }
    writeFileSync(join(folder, "workerd.json"), JSON.stringify(left))
    endLeftover(folder)
    await new Promise((done) => setTimeout(done, 100))
    expect(isAlive(other)).toBe(true)
    expect(existsSync(join(folder, "workerd.json"))).toBe(false)
  })

  test("is found by a note that only a workerd gets, and only while the start lives", async () => {
    const folder = temporary()
    const file = join(folder, "workerd.json")
    const forget = noteRuntime(folder)
    await sleeping(folder, "other")
    expect(existsSync(file)).toBe(false)
    await sleeping(folder, "workerd")
    await until(() => existsSync(file), "the note")
    forget()
    expect(existsSync(file)).toBe(false)
  })
})

test("a damaged note does not stop the start", () => {
  const folder = temporary()
  writeFileSync(join(folder, "workerd.json"), "{")
  endLeftover(folder)
  expect(existsSync(join(folder, "workerd.json"))).toBe(false)
})
