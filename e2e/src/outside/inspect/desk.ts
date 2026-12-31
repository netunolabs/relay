import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { isLoopback } from "@netunolabs/relay-contract"
import type { Browser, Locator, Page } from "playwright"
import { complaintsOf, until } from "../../browser/screen.ts"

const VIEW = { width: 1440, height: 900 }
/** A button that is not there by then will not come. */
const CLICK_MS = 10_000
/** Where the screenshots go, if someone asked for them. */
const { SHOTS } = process.env

type RoomTab = "People" | "Content" | "Frames" | "Calls" | "SQL"
export type RelayView = "Frames" | "Calls" | "Logs" | "Metrics"

/** As a person reads it, one line under the other. */
const textOf = async (where: Locator) =>
  (await where.allInnerTexts()).join("\n")

/** A screenshot, only for whoever wants to look. */
async function shotOf(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

/** How each page looked when something failed. */
export async function shotsOf(chrome: Browser, name: string) {
  const pages = chrome.contexts().flatMap((ctx) => ctx.pages())
  for (const [i, page] of pages.entries()) await shotOf(page, `${name}-${i}`)
}

/** The screen of `relay inspect`, read the way a person reads it. */
export class Desk {
  /** What the page complained about, also when the CSP blocked something. */
  readonly complaints: string[]
  /** What it asked for outside this computer. */
  readonly strays: string[]
  readonly page: Page
  readonly main: Locator
  /** What was opened from a list. */
  readonly detail: Locator
  private readonly chaos: Locator

  private constructor(page: Page, strays: string[]) {
    this.page = page
    this.strays = strays
    this.complaints = complaintsOf(page)
    this.main = page.getByRole("main")
    this.detail = page.getByRole("complementary", { name: "Details" })
    this.chaos = page.getByRole("complementary", { name: "Faults" })
  }

  /** Opens the screen in a browser without internet: only this computer answers. */
  static async open(chrome: Browser, url: string): Promise<Desk> {
    const ctx = await chrome.newContext({ viewport: VIEW, locale: "en-US" })
    ctx.setDefaultTimeout(CLICK_MS)
    const strays: string[] = []
    await ctx.route(
      (asked) => !isLoopback(asked),
      (route) => {
        strays.push(route.request().url())
        return route.abort()
      },
    )
    const desk = new Desk(await ctx.newPage(), strays)
    await desk.page.goto(url)
    return desk
  }

  close() {
    return this.page.context().close()
  }

  shot(name: string) {
    return shotOf(this.page, name)
  }

  /** Waits for a part of the screen to say this. */
  sees(text: string | RegExp, where = this.main) {
    const now = async () => {
      const said = await textOf(where)
      return typeof text === "string" ? said.includes(text) : text.test(said)
    }
    return until(now, `${text} on the inspect screen`)
  }

  /** Waits for a part of the screen to stop saying this. */
  loses(text: string, where = this.main) {
    const now = async () => !(await textOf(where)).includes(text)
    return until(now, `${text} gone from the inspect screen`)
  }

  /** Waits for the room to be like this in the list on the left, such as `hot`. */
  finds(room: string, how: string | RegExp) {
    return this.sees(how, this.listed(room))
  }

  async opens(room: string, tab: RoomTab) {
    const listed = this.listed(room)
    if ((await listed.getAttribute("aria-current")) !== "page")
      await listed.click()
    const chosen = this.page.getByRole("tab", { name: tab })
    // Clicking the tab that is already open closes the detail.
    if ((await chosen.getAttribute("aria-selected")) !== "true")
      await chosen.click()
  }

  async goes(view: RelayView) {
    const nav = this.page.getByRole("navigation", { name: "The whole relay" })
    await nav.getByRole("button", { name: view }).click()
  }

  presses(name: string | RegExp, where = this.main) {
    return where.getByRole("button", { name }).click()
  }

  /** Picks one side of a button split in two. */
  turns(side: string) {
    return this.main.getByRole("radio", { name: side }).click()
  }

  /** Reads the content of the room, and reads it again every little while. */
  async follows(room: string) {
    await this.opens(room, "Content")
    await this.presses(/^(Read the content|Read again)$/)
    await this.main.getByRole("switch", { name: "Follow" }).click()
  }

  /** Picks an option in one of the select boxes. */
  async picks(label: string, option: string | RegExp, where = this.main) {
    await where.getByRole("combobox", { name: label, exact: true }).click()
    const list = this.page.getByRole("listbox", { name: label, exact: true })
    await list.getByRole("option", { name: option }).click()
    if (await list.count()) await this.page.keyboard.press("Escape")
    await list.waitFor({ state: "hidden" })
  }

  /** The rows of a list that are in view. */
  rows(list: "Frames" | "Calls" | "Logs") {
    const all = this.main.getByRole("listbox", { name: list, exact: true })
    return all.getByRole("option")
  }

  /** The numbers of a measure, in the order of the columns. */
  async metric(name: string): Promise<string[]> {
    const row = this.main.getByRole("row").filter({
      has: this.page.getByText(name, { exact: true }),
    })
    return (await row.count()) ? row.getByRole("cell").allInnerTexts() : []
  }

  /** The name of each connection, such as `c1`. A tab that dropped comes back with another. */
  async lines(room: string): Promise<string[]> {
    await this.opens(room, "People")
    const list = this.main.getByRole("list", { name: "People in the room" })
    const said = await list.getByRole("button").allInnerTexts()
    return said.flatMap((row) => row.match(/^c\d+$/m) ?? []).sort()
  }

  async openChaos() {
    if (await this.chaos.count()) return
    await this.page.getByRole("button", { name: /^Faults/ }).click()
    await this.chaos.waitFor()
  }

  /** All the buttons that provoke something. */
  async acts(): Promise<string[]> {
    return this.chaos
      .getByRole("article")
      .getByRole("button")
      .filter({ visible: true })
      .allInnerTexts()
  }

  /** Picks the room in the panel of faults. With a room open, it is that one. */
  async aimsAt(room: string) {
    await this.picks("In which room", room, this.chaos)
  }

  /** Aims at the whole room, or at one tab of it. */
  async aims(tab: string | RegExp = "every tab of the room") {
    await this.picks("In which tab", tab, this.chaos)
  }

  card(name: string): Locator {
    return this.chaos.getByRole("article").filter({
      has: this.page.getByRole("heading", { name, level: 4 }),
    })
  }

  /** Presses a button of the faults, and returns the sentence about what happened. */
  async provokes(name: string, button: string): Promise<string> {
    const card = this.card(name)
    const status = card.getByRole("status")
    // The last sentence goes away by itself, and must not pass for the one of this time.
    await until(
      async () => !(await status.textContent()),
      `the silence of ${name}`,
    )
    await card.getByRole("button", { name: button, exact: true }).click()
    await until(() => status.textContent(), `what happened, from ${name}`)
    return (await status.textContent()) ?? ""
  }

  /** What is on now, one sentence per fault. */
  faults(): Promise<string[]> {
    const on = this.chaos.getByRole("region", { name: "On now" })
    return on.getByRole("listitem").allInnerTexts()
  }

  hasFault(about: string) {
    const now = async () => (await this.faults()).some((f) => f.includes(about))
    return until(now, `the fault "${about}" on the screen`)
  }

  async isOver() {
    const now = async () => (await this.faults()).length === 0
    await until(now, "the end of the fault")
  }

  async undoesAll() {
    await this.chaos.getByRole("button", { name: "Clear all" }).click()
    await this.isOver()
  }

  private listed(room: string): Locator {
    const rooms = this.page.getByRole("region", { name: "Rooms" })
    return rooms.getByRole("button", { name: room })
  }
}
