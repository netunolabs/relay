import type { BrowserContext, Page } from "playwright"
import type { Backstage } from "../backstage.ts"
import type { Screen } from "./screen.ts"

export interface Stage {
  backstage: Backstage
  /** A browser of its own: another person, or another computer. */
  computer(): Promise<BrowserContext>
  open(
    name: string,
    options?: {
      on?: BrowserContext
      /** Another page of the same workspace. */
      page?: string
      editor?: string
      level?: "read"
      prepare?: (page: Page) => Promise<unknown>
      /** False for someone that the room does not let in. */
      stays?: boolean
    },
  ): Promise<Screen>
  /** The workspace, which only this scenario uses. */
  workspace: string
  /** The room of the page that opens when nobody says another one. */
  room: string
}

export type Scenario = (stage: Stage) => Promise<unknown>
