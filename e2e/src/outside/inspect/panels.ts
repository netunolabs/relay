import { until } from "../../browser/screen.ts"
import { expect, same } from "../../steps.ts"
import type { Desk } from "./desk.ts"
import type { Story } from "./story.ts"

/** The room of the example, and its conversation. */
export const ROOM = "example"
const CONVERSATION = "general"
/** The three parts of a ticket: the third is the signature. */
const SIGNED = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]{20,}/

export async function rooms(desk: Desk) {
  await desk.finds(ROOM, "hot")
  await desk.finds(ROOM, /\n2$/)
  same((await desk.lines(ROOM)).length, 2, "the tabs in the list of people")
  await desk.sees("2 connections")
}

/** The name, the pointer and the ticket of a tab. */
export async function people(desk: Desk, story: Story) {
  await desk.opens(ROOM, "People")
  const [name, other] = await Promise.all([story.one.name(), story.two.name()])
  await desk.sees(other)
  await desk.presses("Read the presence")
  await desk.sees(/Read at/)
  await desk.presses(new RegExp(`^${name}`))
  await desk.sees(/cursor[\s\S]+x[\s\S]+0\.\d+/, desk.detail)
  await desk.sees(new RegExp(`sub[\\s\\S]+user:${name}-`), desk.detail)
  await desk.shot("people")
}

export async function content(desk: Desk, text: string) {
  await desk.opens(ROOM, "Content")
  await desk.presses(/^(Read the content|Read again)$/)
  await desk.presses("Doc")
  await desk.sees(text)
  await desk.shot("doc")
  await desk.presses(CONVERSATION)
  await desk.sees("You said: anyone there?")
  await desk.shot("conversation")
}

export async function frames(desk: Desk, story: Story) {
  await desk.opens(ROOM, "Frames")
  await desk.picks("Frame type", /^post \d/)
  await until(
    async () => (await desk.rows("Frames").count()) === 1,
    "a single frame",
  )
  await desk.rows("Frames").first().click()
  await desk.sees(/parts[\s\S]+anyone there\?/, desk.detail)
  await desk.sees(await story.one.name(), desk.detail)
  await desk.shot("frames")
  await desk.presses("Clear the filters")
  await desk.picks("Frame type", /^doc:edit/)
  await desk.sees(/edit \d+: writes/)
}

export async function calls(desk: Desk) {
  await desk.opens(ROOM, "Calls")
  await desk.rows("Calls").filter({ hasText: "turn" }).first().click()
  await desk.sees(/Sent[\s\S]+anyone there\?/, desk.detail)
  await desk.sees(/Received[\s\S]+"You /, desk.detail)
  await desk.sees("200", desk.detail)
  await desk.shot("calls")
}

async function asks(desk: Desk, query: string) {
  await desk.main.getByRole("textbox", { name: "Query" }).fill(query)
  await desk.presses("Run")
}

export async function sql(desk: Desk) {
  await desk.opens(ROOM, "SQL")
  await desk.presses(/^log/)
  await desk.sees("anyone there?")
  await desk.shot("sql")
  await desk.turns("Archive")
  await desk.presses(/^lines/)
  await desk.sees("anyone there?")
  await asks(desk, "DELETE FROM lines")
  await desk.sees("start the query with SELECT")
}

/** Reads the messages on disk: a room that sleeps stays asleep. */
export async function sqlOfTheAsleep(desk: Desk, many: number) {
  await desk.opens(ROOM, "SQL")
  await asks(desk, "SELECT count(*) AS many FROM messages")
  await desk.sees(new RegExp(`many\\s+${many}`))
  await desk.finds(ROOM, "asleep")
}

export async function logs(desk: Desk) {
  await desk.goes("Logs")
  await desk.sees(/turn-failed[\s\S]+example/, desk.rows("Logs"))
  await desk.shot("logs")
}

export async function metrics(desk: Desk) {
  await desk.goes("Metrics")
  await until(async () => (await desk.metric("admit"))[0] === "2", "2 entries")
  await desk.shot("metrics")
}

/** Nothing the screen can ask for brings the signature of a ticket. */
export async function secrets(desk: Desk) {
  const said = await desk.page.evaluate(async (room) => {
    const paths = ["status", "rooms", "lines", "logs", "frames?max=5000"]
    const asked = [...paths, "calls?max=1000", `rooms/${room}/people`]
    const all = asked.map((path) => fetch(`/_inspect/api/${path}`))
    const answers = await Promise.all(all)
    return Promise.all(answers.map((answer) => answer.text()))
  }, ROOM)
  expect(said.join("").includes("claims"), "the screen lost the tickets")
  expect(!said.some((text) => SIGNED.test(text)), "a whole ticket got out")
}
