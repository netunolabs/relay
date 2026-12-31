import { spawn } from "node:child_process"
import { once } from "node:events"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest"
import * as Y from "yjs"
import { Names } from "../../src/inspect/disk/names.ts"
import { Queries } from "../../src/inspect/disk/queries.ts"
import { Reader } from "../../src/inspect/disk/reader.ts"
import { Rooms } from "../../src/inspect/disk/rooms.ts"
import { idOf, Shelves } from "../../src/inspect/disk/shelves.ts"
import { MAX_SQL_ROWS, SQL_MS } from "../../src/inspect/protocol.ts"
import type { Kind } from "../../src/local/engine.ts"
import { WORKER_NAME } from "../../src/local/settings.ts"
import { openStage, type Stage } from "../stage.ts"
import { type Text, until } from "../tab.ts"
import { temporary } from "../temporary.ts"

const NOBODY = new Map<string, number>()
const ENDLESS =
  "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n"

describe("the disk of the rooms", { timeout: 60_000 }, () => {
  let stage: Stage
  let rooms: Rooms
  let queries: Queries
  let reader: Reader
  beforeAll(async () => {
    stage = await openStage()
    const state = dirname(dirname(dirname(stage.engine.fileOf("Room"))))
    const shelves = new Shelves(state)
    reader = new Reader()
    const names = new Names(join(state, "names"))
    rooms = new Rooms(shelves, reader, join(state, "workerd.json"), names)
    queries = new Queries(shelves, reader)
  }, 60_000)
  afterAll(async () => {
    reader.close()
    await stage.stop()
  })

  /** A room with a doc that was already delivered. */
  const written = async (room: string) => {
    const [ana, bia] = await stage.pair(room)
    const text = await ana.text()
    text.write("Once upon a time")
    await text.saved()
    const isAcked = async () => {
      const { blocks } = await stage.info(room)
      return blocks.doc?.pending === 0
    }
    await until(isAcked, "the delivery")
    return { ana, bia, text }
  }
  /** Asking for the doc makes the room save what it heard, without waiting for the delivery. */
  const onDisk = async (room: string, text: Text) => {
    const isThere = async () => {
      const kept = new Y.Doc()
      const { data } = await stage.relay.room(room).getDoc()
      if (data) Y.applyUpdate(kept, Buffer.from(data, "base64"))
      return String(kept.getXmlFragment("default")) === text.read()
    }
    await until(isThere, "the doc on disk")
  }
  const rowOf = async (room: string, connections = NOBODY) =>
    (await rooms.list(connections)).find((row) => row.room === room)
  const sql = (room: string, query: string) =>
    queries.run({ room, of: "room", query })
  const sleep = async (room: string) => {
    const id = await stage.engine.idOf("Room", room)
    return () => stage.engine.hibernate("Room", id)
  }

  test("the id of a name is the one that workerd gives", async () => {
    for (const kind of ["Room", "Archive", "Person"] satisfies Kind[])
      for (const name of ["room", "acme:doc:1", "a".repeat(200)])
        expect(idOf(kind, name)).toBe(await stage.engine.idOf(kind, name))
  })

  test("the list and the SQL do not wake the room, and leave no trace on disk", async () => {
    await written("sleeper")
    expect(await rowOf("sleeper")).toMatchObject({ heat: "hot" })
    const hibernate = await sleep("sleeper")
    expect(await hibernate()).toBe("done")
    const file = stage.engine.fileOf("Room", idOf("Room", "sleeper"))
    await until(() => !existsSync(`${file}-wal`), "the disk closes")
    const before = statSync(file).mtimeMs

    const row = await rowOf("sleeper", new Map([["sleeper", 2]]))
    expect(row).toMatchObject({ heat: "asleep", connections: 2 })
    const [doc] = row?.blocks ?? []
    expect(doc).toMatchObject({ block: "doc", lines: expect.any(Number) })
    expect(doc?.lines).toBeGreaterThan(1)
    expect(row?.archiveBytes).toBeGreaterThan(0)
    const { rows } = await sql("sleeper", "SELECT v FROM meta WHERE k = 'room'")
    expect(rows).toEqual([["sleeper"]])
    await queries.tables("sleeper", "room")

    expect(statSync(file).mtimeMs).toBe(before)
    for (const side of ["-wal", "-shm", "-journal"])
      expect(existsSync(`${file}${side}`)).toBe(false)
    // A room in memory answers "done".
    expect(await hibernate()).toBe("asleep")
    expect(await rowOf("sleeper")).toMatchObject({ heat: "asleep" })
  })

  test("the SQL sees what was just saved", async () => {
    const { text } = await written("fresh")
    const count = async () => {
      const { rows } = await sql("fresh", "SELECT count(*) FROM log")
      return Number(rows[0]?.[0])
    }
    for (let i = 0; i < 5; i++) {
      const before = await count()
      text.write(` ${i}`)
      await onDisk("fresh", text)
      expect(await count()).toBeGreaterThan(before)
    }
  })

  test("the size is the one the room reports, not the size of the WAL", async () => {
    const { text } = await written("full")
    for (let i = 0; i < 30; i++) {
      text.write("letters ".repeat(100))
      await onDisk("full", text)
    }
    const wal = `${stage.engine.fileOf("Room", idOf("Room", "full"))}-wal`
    const { bytes } = await stage.info("full")
    expect(statSync(wal).size).toBeGreaterThan(bytes * 2)
    expect(await rowOf("full")).toMatchObject({ bytes })
  })

  test("a query that never ends is cut, and the next one runs", async () => {
    if (!(await rowOf("held"))) await written("held")
    const read = vi.spyOn(reader, "read")
    onTestFinished(() => read.mockRestore())
    const endless = sql("held", `${ENDLESS}, log`)
    await expect(endless).rejects.toMatchObject({ code: "too_slow" })
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.anything(), SQL_MS)
    expect((await sql("held", "SELECT 1")).rows).toEqual([[1]])
  })

  test("nobody waits for a query to save", async () => {
    const { text } = await written("busy")
    const file = stage.engine.fileOf("Room", idOf("Room", "busy"))
    const slow = new Reader()
    onTestFinished(() => slow.close())
    const ask = (query: string) =>
      slow.read([{ file, statements: [query], most: 1 }], 60_000)
    // The next query finds the process that reads already up, and starts at once.
    await ask("SELECT 1")
    let isOver = false
    const over = () => {
      isOver = true
    }
    ask(`${ENDLESS}, log`).then(over, over)
    for (let i = 0; i < 6; i++) {
      text.write("x")
      await onDisk("busy", text)
    }
    expect(isOver).toBe(false)
  })

  test.for<[query: string, why: string]>([
    ["DELETE FROM log", "SELECT"],
    ["PRAGMA journal_mode = DELETE", "SELECT"],
    ["ATTACH '/etc/passwd' AS x", "SELECT"],
    ["/* SELECT */ DROP TABLE log", "SELECT"],
    ["-- SELECT\nUPDATE meta SET v = 1", "SELECT"],
    ["", "missing query"],
    ["  -- nothing", "missing query"],
    ["WITH a AS (SELECT 1) DELETE FROM log", "readonly"],
    ["SELECT 1; DELETE FROM log", "one statement at a time"],
    ["SELECT 1; -- and\nSELECT 2 /* end */", "one statement at a time"],
    ["SELECT nothing_here FROM log", "no such column"],
    ["SELECT load_extension('x')", "not authorized"],
  ])("refuses %j", async ([query, why]) => {
    if (!(await rowOf("held"))) await written("held")
    await expect(sql("held", query)).rejects.toMatchObject({
      ...{ status: 400, message: expect.stringContaining(why) },
    })
    const { rows } = await sql("held", "SELECT count(*) > 1 FROM log;")
    expect(rows).toEqual([[1]])
  })

  test.for([
    ...[
      "SELECT 1;",
      "SELECT 1 -- end",
      "SELECT 1; -- end",
      "SELECT 1;\n-- a\n",
    ],
    ...["SELECT 1; /* end */ ;", "SELECT 1; /* no end"],
  ])("accepts %j", async (query) => {
    if (!(await rowOf("held"))) await written("held")
    expect((await sql("held", query)).rows).toEqual([[1]])
  })

  test("cuts too many rows, long bytes and long text", async () => {
    if (!(await rowOf("held"))) await written("held")
    const many = await sql(
      ...(["held"] as const),
      "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n",
    )
    expect([many.rows.length, many.isCut]).toEqual([MAX_SQL_ROWS, true])
    const { rows, columns } = await sql(
      ...(["held"] as const),
      "SELECT zeroblob(5000) b, printf('%.*c', 20000, 'x') t, 9007199254740993 n, NULL, 1.5, 7 AS b",
    )
    expect(columns).toEqual(["b", "t", "n", "NULL", "1.5", "b"])
    expect(rows[0]).toEqual([
      { is: "blob", bytes: 5_000, hex: "00".repeat(512) },
      { is: "text", chars: 20_000, start: "x".repeat(10_000) },
      ...["9007199254740993", null, 1.5, 7],
    ])
  })

  test("the tables come with their columns and the row count", async () => {
    if (!(await rowOf("held"))) await written("held")
    const tables = await queries.tables("held", "room")
    const log = tables.find(({ name }) => name === "log")
    expect(log?.columns[0]).toEqual({
      name: "id",
      type: "INTEGER",
      isKey: true,
    })
    expect(log?.rows).toBeGreaterThan(1)
    expect(tables.some(({ name }) => name.startsWith("_cf_"))).toBe(false)
    const archive = await queries.tables("held", "archive")
    expect(archive.map(({ name }) => name)).toContain("lines")
  })

  test("a room that does not exist is a 404, and looking does not create it", async () => {
    for (const of of ["room", "archive"] as const)
      await expect(queries.tables("nobody", of)).rejects.toMatchObject({
        status: 404,
      })
    await expect(sql("nobody", "SELECT 1")).rejects.toMatchObject({
      status: 404,
    })
    expect(await rowOf("nobody")).toBeUndefined()
  })

  test("a room that went cold stays on the list, with what the archive keeps", async () => {
    const { ana, bia } = await written("cold-one")
    ana.leave()
    bia.leave()
    await until(async () => {
      const said = await stage.relay
        .room("cold-one")
        .ask<{ expired: boolean }>("expire")
      return said.expired
    }, "the room goes cold")
    const row = await rowOf("cold-one")
    expect(row).toMatchObject({ heat: "cold", connections: 0 })
    expect(row?.blocks[0]).toMatchObject({ block: "doc" })
    expect(row?.blocks[0]?.lines).toBeGreaterThan(1)

    // Someone comes back and has not opened the doc yet: it is still only in the archive.
    await stage.pair("cold-one")
    const back = await rowOf("cold-one")
    expect(back).toMatchObject({ heat: "hot", blocks: row?.blocks })
  })
})

test("the process that reads the disk does not outlive a killed start", async () => {
  const file = join(temporary(), "one.sqlite")
  new DatabaseSync(file).close()
  const reader = join(import.meta.dirname, "../../src/inspect/disk/reader.ts")
  const code = `
    import { subscribe } from "node:diagnostics_channel"
    import { Reader } from ${JSON.stringify(pathToFileURL(reader).href)}
    subscribe("child_process", ({ process: child }) =>
      child.once("spawn", () => console.log(child.pid)))
    const job = { file: ${JSON.stringify(file)}, statements: [${JSON.stringify(ENDLESS)}], most: 1 }
    await new Reader().read([job], 60_000)`
  const start = spawn(
    ...([process.execPath, ["--input-type=module", "-e", code]] as const),
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  onTestFinished(() => void start.kill("SIGKILL"))
  const [said] = await once(start.stdout, "data")
  const pid = Number(`${said}`)
  const isAlive = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  onTestFinished(() => void (isAlive() && process.kill(pid, "SIGKILL")))
  // Gives it time to get stuck in the query.
  await new Promise((done) => setTimeout(done, 1_000))
  expect(isAlive()).toBe(true)
  start.kill("SIGKILL")
  await until(() => !isAlive(), "the reader dies too")
})

test("a disk reader that does not start fails at once, instead of taking long", async () => {
  const { execPath } = process
  onTestFinished(() => {
    process.execPath = execPath
  })
  process.execPath = join(temporary(), "nothing")
  const reader = new Reader()
  onTestFinished(() => reader.close())
  const job = { file: "nothing", statements: ["SELECT 1"], most: 1 }
  await expect(reader.read([job], 1_000)).rejects.toThrow("crashed")
})

describe("any disk", () => {
  /** Rooms written by hand, with the WAL still open if `isOpen`. */
  function disk(rooms: string[], { isOpen = false } = {}) {
    const root = temporary()
    const dir = join(root, "do", `${WORKER_NAME}-Room`)
    mkdirSync(dir, { recursive: true })
    const reader = new Reader()
    onTestFinished(() => reader.close())
    const files = rooms.map((room) => {
      const file = join(dir, `${idOf("Room", room)}.sqlite`)
      const db = new DatabaseSync(file)
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE meta (k, v)")
      db.prepare("INSERT INTO meta VALUES ('room', ?)").run(room)
      if (isOpen) onTestFinished(() => db.close())
      else db.close()
      return file
    })
    const birth = join(root, "workerd.json")
    const saved = join(root, "names")
    /** What a new `start` finds on the same disk. */
    const again = () =>
      new Rooms(new Shelves(root), reader, birth, new Names(saved))
    return { root, dir, files, birth, saved, again, rooms: again() }
  }

  test("what a killed workerd left does not count as hot", async () => {
    const { rooms, files, birth } = disk(["room"], { isOpen: true })
    const [file = ""] = files
    const [born, old] = [30, 60].map((s) => new Date(Date.now() - s * 1_000))
    if (!born || !old) throw new Error("the dates are missing")
    writeFileSync(birth, "{}")
    utimesSync(birth, born, born)
    expect(await rooms.list(NOBODY)).toMatchObject([{ heat: "hot" }])
    utimesSync(`${file}-wal`, old, old)
    expect(await rooms.list(NOBODY)).toMatchObject([{ heat: "asleep" }])
  })

  test("what was deleted does not count in the size", async () => {
    const { rooms, files } = disk(["room"], { isOpen: true })
    const db = new DatabaseSync(files[0] ?? "")
    onTestFinished(() => db.close())
    db.exec("CREATE TABLE log (data)")
    for (let i = 0; i < 20; i++)
      db.exec("INSERT INTO log VALUES (zeroblob(50000))")
    const [full] = await rooms.list(NOBODY)
    expect(full?.bytes).toBeGreaterThan(20 * 50_000)
    db.exec("DELETE FROM log")
    const [empty] = await rooms.list(NOBODY)
    expect(empty?.bytes).toBeLessThan(50_000)
  })

  test("a damaged file does not hide the others", async () => {
    const { rooms, dir } = disk(["b", "a"])
    writeFileSync(join(dir, `${idOf("Room", "x")}.sqlite`), "not a SQLite file")
    writeFileSync(join(dir, "metadata.sqlite"), "")
    expect(await rooms.list(NOBODY)).toMatchObject([
      ...[{ room: "a" }, { room: "b" }],
    ])
  })

  /** What is left of a room that went cold: its disk, with nothing in it. */
  const cool = (file = "") => {
    const db = new DatabaseSync(file)
    db.exec("DROP TABLE meta")
    db.close()
  }

  test("a room that went cold keeps its name, for the next start too", async () => {
    const { rooms, files, again } = disk(["listed"])
    await rooms.list(NOBODY)
    for (const file of files) cool(file)
    const row = { room: "listed", heat: "cold" }
    expect(await rooms.list(NOBODY)).toMatchObject([row])
    expect(await again().list(NOBODY)).toMatchObject([row])
  })

  test("a name cut in the middle does not damage the others", async () => {
    const { files, again, saved } = disk(["one", "two"])
    for (const file of files) cool(file)
    new Names(saved).meet("one")
    appendFileSync(saved, "\na room that was cu")
    new Names(saved).meet("two")
    expect(await again().list(NOBODY)).toMatchObject([
      ...[{ room: "one" }, { room: "two" }],
    ])
  })

  test("at the limit, the oldest name leaves to make place for the new one", () => {
    const saved = join(temporary(), "names")
    const many = Array.from({ length: 10_001 }, (_, i) => `room-${i}`)
    writeFileSync(saved, many.join("\n"))
    const names = new Names(saved)
    names.meet("newest")
    const kept = ["room-0", "room-1", "room-2", "newest"].map((room) =>
      names.of(idOf("Room", room)),
    )
    expect(kept).toEqual(["", "", "room-2", "newest"])
    expect(readFileSync(saved, "utf8").split("\n")).toHaveLength(10_001)
  })

  test("over the limit for a long time, the file does not grow with every name", () => {
    const saved = join(temporary(), "names")
    const many = Array.from({ length: 10_000 }, (_, i) => `room-${i}`)
    writeFileSync(saved, many.join("\n"))
    const names = new Names(saved)
    const lines = () => readFileSync(saved, "utf8").split("\n")
    for (let i = 0; i < 10_000; i++) names.meet(`more-${i}`)
    expect(lines()).toHaveLength(20_000)
    names.meet("last")
    expect(lines()).toHaveLength(10_000)
    expect([lines()[0], lines().at(-1)]).toEqual(["more-1", "last"])
  })

  test("with no disk at all, there are no rooms", async () => {
    const reader = new Reader()
    onTestFinished(() => reader.close())
    const shelves = new Shelves(join(temporary(), "nothing"))
    const rooms = new Rooms(
      shelves,
      reader,
      "nothing",
      new Names("nothing/nothing"),
    )
    expect(await rooms.list(NOBODY)).toEqual([])
  })
})
