import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ACT_HEADER, API } from "../src/inspect/protocol.ts"
import { identityOf } from "../src/local/leftover.ts"
import { freePort, Running, startIn } from "./running.ts"
import { Tab, until } from "./tab.ts"
import { temporary } from "./temporary.ts"
import { serve } from "./web.ts"

vi.setConfig({ testTimeout: 60_000 })

const APP = join(import.meta.dirname, "app.ts")
const open = new Set<{ stop(): unknown }>()
afterEach(async () => {
  for (const one of open) await one.stop()
  open.clear()
})

const start = async (cwd: string, ...args: string[]) => {
  const running = await startIn(cwd, ...args)
  open.add(running)
  return running
}

const enter = (url: string, name: string, room = "room") => {
  const tab = new Tab(url, name, room)
  open.add({ stop: () => tab.leave() })
  return tab.entered()
}

/** The folder that the terminal shows. */
const folderIn = (out: string) => /folder\s+(.+), deleted/.exec(out)?.[1] ?? ""

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The pid of the `workerd` of a live `start`. */
const runtimeIn = (root: string): number =>
  JSON.parse(readFileSync(join(root, ".relay", "workerd.json"), "utf8")).pid

const together = async (url: string) => {
  const [ana, bia] = [await enter(url, "ana"), await enter(url, "bia")]
  await until(() => bia.others.includes("ana"), "bia sees ana")
  await until(() => ana.others.includes("bia"), "ana sees bia")
  return { ana, bia }
}

describe("relay start", () => {
  test("with nothing set up, two tabs see each other, write and talk to the agent", async () => {
    const root = temporary()
    const one = await start(root)
    const { ana, bia } = await together(one.url)

    const [hers, his] = [await ana.text(), await bia.text()]
    hers.write("Once upon a time")
    await until(
      () => his.read().includes("Once upon a time"),
      "the doc arrives",
    )
    await hers.saved()

    const [asks, sees] = [await ana.chat(), await bia.chat()]
    const pieces = new Set<string>()
    sees.conversation.subscribe(() => pieces.add(sees.saying))
    asks.conversation.post({ text: "what time is it?", to: ["agent:clock"] })
    await until(() => sees.said.length === 2, "the answer ends")
    expect([...pieces].some(Boolean), "it shows up bit by bit").toBe(true)
    expect(sees.said[1]).toContain("what time is it?")
    expect(sees.said[1]).toContain("example agent")

    ana.leave()
    bia.leave()
    expect(await one.stop("SIGINT")).toBe(0)
    // No errors and no metrics: the terminal belongs to the person coding.
    expect(one.out.split("Ctrl+C to stop")[1]?.trim()).toBe("")

    const two = await start(root)
    const caio = await enter(two.url, "caio")
    expect((await caio.text()).read()).toContain("Once upon a time")
    expect((await caio.chat()).said).toEqual(sees.said)
  })

  test("closes in silence while a fault waits for a busy room", async () => {
    const mute = await serve(() => {})
    const running = await start(temporary(), "--agent", mute.url.href)
    const chat = await (await enter(running.url, "ana")).chat()
    chat.conversation.post({ text: "think hard", to: ["agent:mute"] })
    const asked = await fetch(`${running.url}${API}/chaos`, {
      ...{ method: "POST", headers: { [ACT_HEADER]: "1" } },
      body: JSON.stringify({
        ...{ do: "alarm", room: "room", how: "lose", for: 60_000 },
      }),
    })
    expect(asked.status).toBe(200)
    // The delivery alarm fires 2 s after the message, and the fault waits 3 s more for the room.
    await new Promise((done) => setTimeout(done, 3_000))
    expect(await running.stop("SIGINT")).toBe(0)
    expect(running.out.split("Ctrl+C to stop")[1]?.trim()).toBe("")
  })

  test("prints the props that RelayProvider takes", async () => {
    const { out, url } = await start(temporary(), "--mode", "embedded")
    expect(out).toContain(`const ticket = devTicket("${url}")`)
    expect(out).toContain("<RelayProvider ticket={ticket}>")
  })

  test("two in the same folder: the second refuses, and the first keeps running", async () => {
    const root = temporary()
    const one = await start(root)
    const again = ["start", "--port", `${await freePort()}`]
    const two = new Running(root, again)
    expect(await two.exit).toBe(1)
    expect(two.out).toContain("a `relay start` is already running")
    await enter(one.url, "ana")
  })

  test.skipIf(!identityOf(process.pid))(
    "after one is killed, the next closes the leftovers and finds the rooms",
    async () => {
      const root = temporary()
      const one = await start(root)
      const text = await (await enter(one.url, "ana")).text()
      text.write("Once upon a time")
      await text.saved()
      const pid = runtimeIn(root)
      open.add({ stop: () => isAlive(pid) && process.kill(pid, "SIGKILL") })
      await one.stop("SIGKILL")
      expect(isAlive(pid)).toBe(true)
      const two = await start(root)
      // A dead process keeps its pid until the system collects it.
      await until(() => !isAlive(pid), "the leftover goes")
      const bia = await enter(two.url, "bia")
      expect((await bia.text()).read()).toContain("Once upon a time")
    },
  )

  test("with mode none in the config file, there is only presence", async () => {
    const root = temporary()
    const file = { name: "acme", url: "https://relay.acme.com" }
    writeFileSync(
      join(root, "netuno-relay.json"),
      JSON.stringify({ ...file, upstream: "none" }),
    )
    const { url, out } = await start(root)
    expect(out).toContain("none")
    const { ana } = await together(url)
    expect(await ana.refusals()).toEqual(["disabled", "disabled"])
  })

  test("with --reset, the rooms go and the keys stay", async () => {
    const root = temporary()
    const one = await start(root)
    const ana = await enter(one.url, "ana")
    const text = await ana.text()
    text.write("goodbye")
    await text.saved()
    ana.leave()
    await one.stop()
    const keyOf = () =>
      JSON.parse(readFileSync(join(root, ".relay", "keys.json"), "utf8")).key
    const before = keyOf()

    const two = await start(root, "--reset")
    const bia = await enter(two.url, "bia")
    expect((await bia.text()).read()).not.toContain("goodbye")
    expect(keyOf()).toEqual(before)
  })

  test("with --ephemeral, leaves nothing in the folder", async () => {
    const root = temporary()
    const one = await start(root, "--ephemeral", "--verbose")
    const temporaryPath = folderIn(one.out)
    expect(existsSync(temporaryPath)).toBe(true)
    await enter(one.url, "ana")
    // Metrics only show up when asked for.
    await one.says('"ev":')
    await one.stop()
    expect(existsSync(temporaryPath)).toBe(false)
    expect(existsSync(join(root, ".relay"))).toBe(false)
  })
})

// In a compound command, the shell sits between the relay and the app, and both get the signal.
const composed = (command: string) => `${command} && true`

describe("relay start with your app", () => {
  const withApp = async () => {
    const port = await freePort()
    const app = `http://127.0.0.1:${port}`
    const exec = composed(`PORT=${port} "${process.execPath}" "${APP}"`)
    const api = ["--api", `${app}/internal/relay`, "--exec", exec]
    const running = await start(temporary(), "--fast", ...api)
    const isUp = () => fetch(app).then(Boolean, () => false)
    await until(isUp, "the app starts")
    return { running, app }
  }

  test("on another port, prints the URL that the app must use", async () => {
    const { out, url } = await start(temporary(), "--exec", "sleep 60")
    expect(out).toContain(`devTicket("${url}")`)
  })

  test("the --exec app keeps the rooms, with the keys from the environment", async () => {
    const { running, app } = await withApp()
    const chat = await (await enter(running.url, "ana")).chat()
    chat.conversation.post({ text: "keep this" })
    const kept = async () => (await fetch(`${app}/kept`)).text()
    const isKept = async () => (await kept()).includes("keep this")
    await until(isKept, "the message reaches the app")
  })

  test("when the app exits, the relay closes too, with the same code", async () => {
    const { running, app } = await withApp()
    await fetch(`${app}/quit`).catch(() => {})
    expect(await running.exit).toBe(7)
    expect(running.out).toContain("the --exec app exited with code 7")
  })

  test("a signal reaches the app, and the relay waits for it to close", async () => {
    const { running, app } = await withApp()
    expect(await running.stop("SIGTERM")).toBe(0)
    expect(running.out).toContain("the app closed")
    await expect(fetch(app)).rejects.toThrow()
  })

  test("a terminal Ctrl+C reaches every process, and the app still closes cleanly", async () => {
    const slow =
      "process.on('SIGINT',()=>setTimeout(()=>{console.log('closed');process.exit(0)},400));setInterval(()=>{},1e3);console.log('ready')"
    const exec = composed(`"${process.execPath}" -e "${slow}"`)
    const root = temporary()
    const running = await start(root, "--exec", exec)
    await running.says("\nready")
    const pid = runtimeIn(root)
    running.process.kill("SIGINT")
    process.kill(pid, "SIGINT")
    expect(await running.exit).toBe(0)
    expect(running.out).toContain("\nclosed")
    expect(running.out).not.toMatch(/crash/)
  })

  test("a signal during the first command does not start the second", async () => {
    const slow =
      "process.on('SIGTERM',()=>process.exit(4));setInterval(()=>{},1e3);console.log('first')"
    const exec = `"${process.execPath}" -e "${slow}"; echo second`
    const running = await start(temporary(), "--exec", exec)
    await running.says("\nfirst")
    expect(await running.stop("SIGTERM")).toBe(4)
    expect(running.out).not.toContain("\nsecond")
  })

  test("what the command left in the background dies with the relay", async () => {
    const behind =
      "process.on('SIGTERM',()=>{});setInterval(()=>{},1e3);console.log('behind',process.pid)"
    const exec = `"${process.execPath}" -e "${behind}" & while [ ! -e go ]; do sleep 0.1; done; exit 5`
    const root = temporary()
    const running = await start(root, "--exec", exec)
    await running.says(/behind \d+/)
    const pid = Number(/behind (\d+)/.exec(running.out)?.[1])
    expect(isAlive(pid)).toBe(true)
    writeFileSync(join(root, "go"), "")
    expect(await running.exit).toBe(5)
    await until(() => !isAlive(pid), "it dies")
  })

  test("a second signal does not wait, and does not leave the app behind", async () => {
    const stuck =
      "process.on('SIGTERM',()=>console.log('heard'));setInterval(()=>{},1e3);console.log('stuck',process.pid)"
    const exec = composed(`"${process.execPath}" -e "${stuck}"`)
    const running = await start(temporary(), "--ephemeral", "--exec", exec)
    await running.says(/stuck \d+/)
    const path = folderIn(running.out)
    expect(existsSync(path)).toBe(true)
    const pid = Number(/stuck (\d+)/.exec(running.out)?.[1])
    running.process.kill("SIGTERM")
    await running.says("\nheard")
    await new Promise((done) => setTimeout(done, 600))
    expect(running.process.exitCode).toBeNull()
    expect(await running.stop("SIGTERM")).toBe(130)
    await until(() => !isAlive(pid), "the app dies")
    expect(existsSync(path)).toBe(false)
  })
})
