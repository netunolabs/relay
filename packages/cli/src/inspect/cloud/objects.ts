import type { MetricRow } from "../protocol.ts"
import type { Cloudflare, Row } from "./cloudflare.ts"

const NAMESPACES = "workers/durable_objects/namespaces"
const PAGE = 10_000
/** An account with more objects than this would cost too many requests. */
const MAX_PAGES = 10
const KEEP_MS = 300_000

/** The objects of this Worker, counted through REST. It gives the id of each one, not the name. */
export class Objects {
  private readonly cloudflare: Cloudflare
  private readonly script: string
  private kept: { row: MetricRow; until: number } | null = null

  constructor(cloudflare: Cloudflare, script: string) {
    this.cloudflare = cloudflare
    this.script = script
  }

  /** How many there are of each class. `count` is how many keep something. */
  async row(): Promise<MetricRow> {
    const now = Date.now()
    if (this.kept && this.kept.until > now) return this.kept.row
    const classes = await Promise.all(
      (await this.namespaces()).map(async ({ id, class: name }) => {
        const path = `${NAMESPACES}/${id}/objects`
        const { objects, isCut } = await this.pages(path)
        return { name: isCut ? `${name}, at least` : `${name}`, objects }
      }),
    )
    const all = classes.flatMap(({ objects }) => objects)
    const row: MetricRow = {
      ...{ of: "objects", times: all.length, at: now },
      count: all.filter(({ hasStoredData }) => hasStoredData).length,
      ...{ ms: { mean: 0, most: 0 }, age: 0 },
      outcomes: Object.fromEntries(
        classes.map(({ name, objects }) => [name, objects.length]),
      ),
    }
    this.kept = { row, until: now + KEEP_MS }
    return row
  }

  private async namespaces(): Promise<Row[]> {
    const { rows } = await this.cloudflare.list(NAMESPACES, {
      per_page: "1000",
    })
    return rows.filter(({ script }) => script === this.script)
  }

  private async pages(
    path: string,
  ): Promise<{ objects: Row[]; isCut: boolean }> {
    const objects: Row[] = []
    let cursor: string | null = null
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await this.cloudflare.list(path, {
        limit: `${PAGE}`,
        ...(cursor ? { cursor } : {}),
      })
      objects.push(...page.rows)
      cursor = page.cursor
      if (!cursor) break
    }
    return { objects, isCut: cursor !== null }
  }
}
