import type { BrowserContext, Locator, Page } from "playwright"
import { until as within } from "../watch.ts"

export interface Visit {
  name: string
  /** The workspace, and the page open in it. */
  space: string
  page: string
  editor?: string
  level?: "read"
}

/** What the page says of a room with no connection. */
export const OFFLINE = "No connection. Trying to reconnect…"

/** Waits for something to show on a screen, also with the room and the API far from here. */
export const until = <T>(read: () => T | Promise<T>, what: string) =>
  within(read, what, { ms: 20_000, every: 50 })

/** Keeps the page on the machine, as a desktop app does: it also opens with no network. */
export async function keepShell(ctx: BrowserContext) {
  // Served by the test, the page does not count as local, and Chrome blocks the WebSocket.
  await ctx.grantPermissions(["local-network-access"])
  for (const path of ["/main.js", "/style.css", "/?*"]) {
    const kept = new Map<string, { body: Buffer; type: string }>()
    await ctx.route(path, async (route) => {
      const url = route.request().url()
      const known = kept.get(url)
      if (known)
        return route.fulfill({ body: known.body, contentType: known.type })
      const response = await route.fetch()
      const type = response.headers()["content-type"] ?? ""
      kept.set(url, { body: await response.body(), type })
      return route.fulfill({ response })
    })
  }
}

// With no network, the browser itself complains about the failed request and connection.
const OF_NETWORK = /^(Failed to load|WebSocket connection to)/

/** What the page complains about, from now on. */
export function complaintsOf(page: Page): string[] {
  const complaints: string[] = []
  page.on("pageerror", (e) => complaints.push(e.message))
  page.on("console", (m) => {
    if (m.type() === "error" && !OF_NETWORK.test(m.text()))
      complaints.push(m.text())
  })
  return complaints
}

/** What an editor shows, without the name of each cursor. */
export const textIn = (editor: Locator): Promise<string> =>
  editor.evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement
    for (const caret of copy.querySelectorAll(".collaboration-carets__caret"))
      caret.remove()
    return [...copy.children].map((block) => block.textContent).join("\n")
  })

/** A tab of the `dev` page, read the way a person reads it. */
export class Screen {
  readonly page: Page
  readonly name: string
  /** The main text. */
  readonly editor: Locator
  readonly notes: Locator
  /** The two conversations of the room. */
  readonly chat: Locator
  readonly help: Locator
  /** The message box of the main conversation. */
  readonly message: Locator
  /** The folders and the pages of the workspace. */
  readonly tree: Locator
  /** The room of each ticket that this tab asked for. A connection spends one. */
  readonly tickets: string[] = []
  /** What the page complained about. A scenario that works leaves nothing here. */
  readonly errors: string[]

  private constructor(page: Page, name: string) {
    this.page = page
    this.name = name
    this.editor = page.getByRole("textbox", { name: "Main text" })
    this.notes = page.getByRole("textbox", { name: "Notes" })
    this.chat = page.getByRole("region", { name: "Conversation" })
    this.help = page.getByRole("region", { name: "Help" })
    this.message = this.chat.getByRole("textbox", { name: "Message" })
    this.tree = page.getByRole("navigation", { name: "Pages" })
    page.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url())
      if (pathname === "/ticket")
        this.tickets.push(searchParams.get("room") ?? "")
    })
    this.errors = complaintsOf(page)
  }

  static async open(
    ctx: BrowserContext,
    visit: Visit,
    prepare: (page: Page) => Promise<unknown> = async () => {},
  ): Promise<Screen> {
    const page = await ctx.newPage()
    const screen = new Screen(page, visit.name)
    await prepare(page)
    await page.goto(`/?${new URLSearchParams({ ...visit })}`)
    return screen
  }

  /** Waits for both texts, from the room or from the local copy: an editor is on screen, locked, before its text is. */
  async ready() {
    const busy = this.page.locator('section[aria-busy="true"]')
    await this.editor.waitFor()
    await until(
      async () => !(await busy.count()),
      `${this.name} to see the doc`,
    )
  }

  text(editor = this.editor): Promise<string> {
    return textIn(editor)
  }

  status(name: string): Promise<string | null> {
    return this.page.getByRole("status", { name, exact: true }).textContent()
  }

  says(status: string, want: string) {
    const now = async () => (await this.status(status)) === want
    return until(now, `${this.name}: ${status} to say "${want}"`)
  }

  sees(text: string, editor = this.editor) {
    const now = async () => (await this.text(editor)).includes(text)
    return until(now, `${this.name} to see "${text.slice(0, 40)}"`)
  }

  /** The whole text is this, and nothing else. */
  reads(text: string, editor = this.editor) {
    const now = async () => (await this.text(editor)) === text
    return until(now, `${this.name} to read only "${text}"`)
  }

  /** Someone on this page. */
  here(name: string): Locator {
    const people = this.page.getByRole("list", { name: "In the room" })
    return people.getByTitle(name, { exact: true })
  }

  /** A page, in the tree. */
  link(name: string): Locator {
    return this.tree.getByRole("link", { name, exact: true })
  }

  /** Creates a page, or renames the open one. */
  async names(name: string, button: "Create page" | "Rename this one") {
    const field = this.page.getByLabel("Page name")
    await field.fill(name)
    await this.button(button).click()
    const isDone = async () => !(await field.inputValue())
    await until(isDone, `the API to accept "${name}"`)
  }

  /** Waits for the tree to show these people on a page, and nobody else. */
  finds(page: string, ...names: string[]) {
    const all = this.tree.getByRole("list", { name: `In ${page}`, exact: true })
    const now = async () => {
      const titles = await all
        .getByRole("listitem")
        .evaluateAll((items) => items.map((item) => item.getAttribute("title")))
      return titles.sort().join() === names.toSorted().join()
    }
    const who = names.join(" and ") || "nobody"
    return until(now, `${this.name} to find ${who} on "${page}"`)
  }

  /** Moves the cursor to the end of a text. */
  async toEnd(editor = this.editor) {
    await editor.press("ControlOrMeta+a")
    await editor.press("ArrowRight")
  }

  async type(text: string, editor = this.editor) {
    await this.toEnd(editor)
    await this.page.keyboard.type(text)
  }

  /** A button in the toolbar of the main text. */
  tool(name: string): Locator {
    const main = this.page.getByRole("region", { name: "Main text" })
    return main.getByRole("button", { name })
  }

  button(name: string): Locator {
    return this.page.getByRole("button", { name })
  }
}
