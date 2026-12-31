import { join } from "node:path"
import { expect, onTestFinished, test } from "vitest"
import { Calls } from "../../src/inspect/calls.ts"
import { Names } from "../../src/inspect/disk/names.ts"
import { Reader } from "../../src/inspect/disk/reader.ts"
import { Rooms } from "../../src/inspect/disk/rooms.ts"
import { Shelves } from "../../src/inspect/disk/shelves.ts"
import { chaos, status } from "../../src/inspect/examples.ts"
import { Logbook } from "../../src/inspect/logbook.ts"
import type { LiveMessage } from "../../src/inspect/protocol.ts"
import { Pump } from "../../src/inspect/pump.ts"
import { Outbound } from "../../src/local/outbound.ts"
import { until } from "../tab.ts"
import { temporary } from "../temporary.ts"
import { passing } from "./passing.ts"

test("a person who leaves a room changes the list, even if the disk does not change", async () => {
  const { tab, recorder } = await passing()
  const root = temporary()
  const names = new Names(join(root, "names"))
  const pump = new Pump({
    ...{ status, recorder, logbook: new Logbook() },
    calls: new Calls(new Outbound({ api: null, agent: null })),
    rooms: new Rooms(new Shelves(root), new Reader(), "nothing", names),
    chaos: {
      ...{ provoke: async () => chaos, faults: () => [] },
      changed: () => () => {},
    },
  })
  const heard: LiveMessage[] = []
  onTestFinished(pump.listen((message) => heard.push(message)))
  expect(heard).toMatchObject([{ t: "hello", lines: [{ room: "room" }] }])
  tab.destroy()
  await until(() => heard.some(({ t }) => t === "rooms"), "the rooms")
  const [, ...told] = heard.filter(({ t }) => t !== "frames")
  expect(told).toEqual([{ t: "lines", lines: [] }, { t: "rooms" }])
})
