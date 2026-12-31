import type { Browser, BrowserContext, Locator, Page } from "playwright"
import { complaintsOf, OFFLINE, textIn, until } from "../browser/screen.ts"
import { expect } from "../steps.ts"

const textOf = async (place: Locator) => (await place.textContent()) ?? ""

/** Runs in the page, before the app: `devTicket` finds who this tab is, and draws nobody. */
const isCalled = (name: string) =>
  sessionStorage.setItem("realtime:dev-user", `${name}-1`)

/** A tab of the React example, read the way a person reads it. */
export class Tab {
  /** What the page complained about. */
  readonly complaints: string[]
  private readonly page: Page
  private readonly which: string
  private readonly editor: Locator
  private readonly log: Locator
  private readonly again: Locator

  private constructor(page: Page, which: string) {
    this.page = page
    this.which = which
    this.complaints = complaintsOf(page)
    this.editor = page.getByRole("textbox", { name: "Room doc" })
    this.log = page.getByRole("log")
    this.again = this.log.getByRole("button", { name: "Ask again" })
  }

  /** `which` is what the failures call it. Without a `name`, `devTicket` draws one. */
  static async open(
    ctx: BrowserContext,
    url: string,
    which: string,
    name = "",
  ) {
    const tab = new Tab(await ctx.newPage(), which)
    if (name) await tab.page.addInitScript(isCalled, name)
    await tab.page.goto(url)
    await tab.says("Connected")
    return tab
  }

  /** The name that `devTicket` gave this tab. */
  name(): Promise<string> {
    return textOf(this.page.locator(".here strong"))
  }

  /** The whole connection line: with something left to save, it says more than that it is connected. */
  says(what: string) {
    const line = this.page.locator(".connection")
    const now = async () => (await textOf(line)) === what
    return this.until(now, `saying "${what}"`)
  }

  isOffline() {
    const line = this.page.locator(".connection")
    const now = async () => (await textOf(line)).startsWith(OFFLINE)
    return this.until(now, "noticing it has no connection")
  }

  /** How many people are in the room, this one included. */
  counts(people: number) {
    const list = this.page.getByRole("list", { name: "In the room" })
    const now = async () =>
      (await list.getByRole("listitem").count()) === people
    return this.until(now, `counting ${people} in the room`)
  }

  async points() {
    const box = await this.page.getByRole("main").boundingBox()
    if (!box) throw new Error(`${this.which} does not show the room`)
    await this.page.mouse.move(box.x + 40, box.y + 40)
    await this.page.mouse.move(box.x + 80, box.y + 60, { steps: 4 })
  }

  seesPointerOf(name: string) {
    const pointer = this.page.locator(".cursor", { hasText: name })
    return this.until(() => pointer.count(), `seeing the pointer of ${name}`)
  }

  seesCaretOf(name: string) {
    const caret = this.page.locator(".collaboration-carets__label")
    const now = () => caret.filter({ hasText: name }).count()
    return this.until(now, `seeing where ${name} writes`)
  }

  async writes(text: string) {
    await this.editor.press("ControlOrMeta+a")
    await this.editor.press("ArrowRight")
    await this.page.keyboard.type(text)
  }

  text(): Promise<string> {
    return textIn(this.editor)
  }

  reads(text: string) {
    const now = async () => (await this.text()).includes(text)
    return this.until(now, `reading "${text}" in the doc`)
  }

  async posts(text: string) {
    await this.page.getByRole("textbox", { name: "Message" }).fill(text)
    await this.page.getByRole("button", { name: "Send" }).click()
  }

  /** The text of each message, in order. */
  said(): Promise<string[]> {
    return this.log.locator("li > div > p").allTextContents()
  }

  hears(text: string) {
    const now = async () => (await textOf(this.log)).includes(text)
    return this.until(now, `reading "${text}" in the conversation`)
  }

  /** The agent repeated this, and ended: half an answer does not come back from disk. */
  async isAnswered(text: string) {
    await this.hears(`You said: ${text}`)
    const busy = this.log.locator('[aria-busy="true"]')
    const now = async () => (await busy.count()) === 0
    return this.until(now, `seeing the answer to "${text}" end`)
  }

  /** The room gave up on the last answer. */
  canAskAgain() {
    return this.until(() => this.again.count(), "being able to ask again")
  }

  async asksAgain() {
    await this.canAskAgain()
    await this.again.click()
  }

  /** The notice in place of the doc. */
  isTold(text: string) {
    const section = this.page.getByRole("region", { name: "Doc" })
    const now = async () => (await textOf(section)).includes(text)
    return this.until(now, `reading "${text}" in place of the doc`)
  }

  private until(read: () => unknown, what: string) {
    return until(read, `${this.which} ${what}`)
  }
}

/** Two tabs of the same browser: each one is a person. */
export async function twoTabs(chrome: Browser, url: string) {
  const ctx = await chrome.newContext()
  const open = (which: string) => Tab.open(ctx, url, which)
  // A name that is never drawn: two tabs with the same one look like one person on the screen.
  const one = await Tab.open(ctx, url, "First tab", "Ana")
  const two = await open("Second tab")
  await Promise.all([one.counts(2), two.counts(2)])
  await one.points()
  await two.seesPointerOf(await one.name())
  return { ctx, open, both: [one, two], one, two }
}

export type Tabs = Awaited<ReturnType<typeof twoTabs>>

export function assertQuiet(...tabs: { complaints: string[] }[]) {
  const complaints = tabs.flatMap((tab) => tab.complaints)
  expect(!complaints.length, `the page complained: ${complaints.join(" | ")}`)
}
