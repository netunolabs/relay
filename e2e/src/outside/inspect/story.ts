import { until } from "../../browser/screen.ts"
import { expect, same } from "../../steps.ts"
import type { Tab, Tabs } from "../tab.ts"

const times = (text: string, word: string) => text.split(word).length - 1

/** Everything the two tabs wrote. After each fault, it is all still there, only once. */
export class Story {
  readonly one: Tab
  readonly two: Tab
  private readonly words: string[] = []
  private readonly asked: string[] = []
  private readonly ending: string

  /** `ending` is how the agent ends every answer. */
  constructor({ one, two }: Tabs, ending: string) {
    this.one = one
    this.two = two
    this.ending = ending
  }

  /** Each question has its answer. */
  get messages() {
    return this.asked.length * 2
  }

  /** A new word at the end of the doc. */
  async writes(tab: Tab, word: string) {
    expect(
      !this.words.some((known) => known.includes(word)),
      `"${word}" was already used`,
    )
    this.words.push(word)
    await tab.writes(` ${word}`)
  }

  /** Writes, and waits for the other tab to read. */
  async tells(word: string) {
    await this.writes(this.one, word)
    await this.two.reads(word)
  }

  async asks(tab: Tab, question: string) {
    this.asked.push(question)
    await tab.posts(question)
  }

  /** Each question is there only once, and has a whole answer. */
  isAnswered(tab: Tab) {
    const many = this.asked.length
    return until(async () => {
      const said = await tab.said()
      const asked = said.filter((text) => this.asked.includes(text))
      const answered = said.filter((text) => text.endsWith(this.ending))
      return asked.length === many && answered.length === many
    }, `${many} whole answers in the conversation`)
  }

  /** The two tabs are in the room, up to date, and with the whole story. */
  async isWhole(...tabs: Tab[]) {
    const all = tabs.length ? tabs : [this.one, this.two]
    await Promise.all(all.map((tab) => tab.says("Connected")))
    await until(async () => {
      const [first, ...others] = await Promise.all(all.map((t) => t.text()))
      return others.every((text) => text === first)
    }, "the same doc in every tab")
    const text = (await all[0]?.text()) ?? ""
    const counts = this.words.map((word) => [word, times(text, word)])
    same(
      counts,
      this.words.map((word) => [word, 1]),
      "the doc",
    )
    await Promise.all(all.map((tab) => this.isAnswered(tab)))
  }
}
