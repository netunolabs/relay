import { globSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { Browser, Page } from "playwright"
import { complaintsOf, textIn, until } from "../browser/screen.ts"
import { expect, type Step } from "../steps.ts"
import type { Place } from "./place.ts"
import { pageOf } from "./program.ts"
import { writeReadme } from "./readme.ts"

/** The example, already installed, with a relay live on this port. */
interface Ground {
  place: Place
  step: Step
  chrome: Browser
  app: string
  port: number
}

type Prove = (one: Page, two: Page) => Promise<unknown>

const TOGETHER = /^Here now: [^,]+, [^,]+$/

async function talk(one: Page, two: Page) {
  await one.getByRole("button", { name: "Say hi to the agent" }).click()
  const answer = two.getByText("You said: Hi!")
  await until(() => answer.count(), "the agent's answer in the other tab")
}

async function write(one: Page, two: Page) {
  const editorOf = (page: Page) => page.locator('[contenteditable="true"]')
  await editorOf(one).click()
  await one.keyboard.type("Once upon a time")
  const now = async () =>
    (await textIn(editorOf(two))).includes("Once upon a time")
  await until(now, "the doc in the other tab")
}

const APP = "src/App.tsx"
const PAGE = JSON.stringify(`./${basename(APP)}`)
/** What a new Vite app has around the page. The README cannot count on the example. */
const MAIN = `import { createRoot } from "react-dom/client"
import App from ${PAGE}

const root = document.getElementById("root")
if (root) createRoot(root).render(<App />)
`
// Next to the app, its types: without the `import`, they would hide those of the whole package.
const TYPES = "src/room-types.ts"
const PAGES: [readme: string, prove: Prove, types: string[]][] = [
  ["README.md", talk, []],
  ["packages/client/README.md", write, [TYPES]],
]

async function inTwoTabs(chrome: Browser, url: string, prove: Prove) {
  const ctx = await chrome.newContext()
  const [one, two] = [await ctx.newPage(), await ctx.newPage()]
  const complaints = [one, two].map(complaintsOf)
  for (const page of [one, two]) await page.goto(url)
  for (const page of [one, two]) {
    const title = page.getByRole("heading")
    const now = async () => TOGETHER.test((await title.textContent()) ?? "")
    await until(now, "the two tabs seeing each other")
  }
  await prove(one, two)
  expect(!complaints.flat().length, `the page complained: ${complaints.flat()}`)
  await ctx.close()
}

function strip(app: string) {
  const src = join(app, "src")
  for (const file of globSync("*", { cwd: src })) rmSync(join(src, file))
  writeFileSync(join(src, "main.tsx"), MAIN)
}

/** Each README, with its app in place of the example: whoever copies it gets what it promises. */
export async function snippets({ place, step, chrome, app, port }: Ground) {
  for (const [readme, prove, types] of PAGES)
    await step(`the app of ${readme} builds and runs in two tabs`, async () => {
      strip(app)
      writeReadme(app, readme, APP, { 8790: port })
      for (const file of types) writeReadme(app, readme, file)
      await place.build(app)
      const vite = place.start(app, ["npx", "vite", "preview"])
      await inTwoTabs(chrome, await pageOf(vite), prove)
    })
}
