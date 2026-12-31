const REPEAT_MS = 60_000

/** The sentences said in the last minute: a room that retries would repeat them every few seconds. */
export class Recent {
  private readonly told = new Map<string, number>()

  isNew(line: string): boolean {
    const now = performance.now()
    if (now - (this.told.get(line) ?? -REPEAT_MS) < REPEAT_MS) return false
    this.told.set(line, now)
    return true
  }

  forget() {
    this.told.clear()
  }
}
