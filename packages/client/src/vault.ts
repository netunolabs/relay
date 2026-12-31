import { Listeners } from "./listeners.ts"

const ROOT = "realtime1"
const LIMIT_MS = 3_000
const ROUNDS = 3

/**
 * A short number in place of the name: the mark of whoever signed out stays in the browser. The
 * math is cyrb53, by bryc.
 */
function digest(text: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2_654_435_761)
    b = Math.imul(b ^ text.charCodeAt(i), 1_597_334_677)
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`
}

// In some browsers even naming `localStorage`, or creating a channel, throws.
function attempt<T>(work: () => T): T | null {
  try {
    return work()
  } catch {
    return null
  }
}

const page = globalThis as unknown as Partial<EventTarget>

const settled = (request: IDBOpenDBRequest): Promise<void> =>
  new Promise((done) => {
    request.onsuccess = request.onerror = () => done()
    setTimeout(done, LIMIT_MS)
  })

/**
 * What the relay keeps in this browser for a person. After they sign out, in any tab, nothing else
 * gets in.
 */
export class Vault {
  readonly person: string
  /** Another tab signed out of this account. */
  readonly onSealed = new Listeners<[]>()
  private readonly mark: string
  private readonly epoch: string | null
  private sealed = false
  private news: BroadcastChannel | null = null

  constructor(person: string) {
    this.person = person
    this.mark = `${ROOT}:epoch:${digest(person)}`
    this.epoch = this.read()
  }

  /** A name for this person only. Encoded, none is a prefix of another. */
  name(...parts: string[]): string {
    return [ROOT, ...[this.person, ...parts].map(encodeURIComponent)].join(":")
  }

  /** False after signing out. Check it before each write. */
  get isOpen(): boolean {
    return !this.sealed && this.read() === this.epoch
  }

  /** Starts to notice when another tab signs out. */
  watch() {
    if (this.sealed || this.news) return
    page.addEventListener?.("storage", this.look)
    page.addEventListener?.("pageshow", this.look)
    this.news = attempt(() => new BroadcastChannel(this.mark))
    if (!this.news) return
    // The message brings the new mark: a tab that already has it signed in after that sign-out.
    this.news.onmessage = ({ data }) => {
      if (data !== this.epoch) this.close()
    }
    // Outside the browser, an open channel would keep the process alive.
    ;(this.news as { unref?(): void }).unref?.()
  }

  unwatch() {
    page.removeEventListener?.("storage", this.look)
    page.removeEventListener?.("pageshow", this.look)
    this.news?.close()
    this.news = null
  }

  // `storage` also works where there is no channel. A page the browser kept for the back button
  // heard neither.
  private look = () => {
    if (!this.isOpen) this.close()
  }

  private close() {
    if (this.sealed) return
    this.sealed = true
    this.unwatch()
    this.onSealed.tell()
  }

  /**
   * From here on nothing gets in, in any tab. It also counts for a tab that already knew of another
   * sign-out: the person may have signed in again.
   */
  seal() {
    this.sealed = true
    this.unwatch()
    const next = String(Number(this.read() ?? 0) + 1)
    attempt(() => localStorage.setItem(this.mark, next))
    attempt(() => {
      const news = new BroadcastChannel(this.mark)
      news.postMessage(next)
      news.close()
    })
  }

  /**
   * Deletes everything kept for this person. A database that is opening now is not listed yet:
   * those in `known` always go.
   */
  async wipe(known: readonly string[] = []) {
    this.wipeKeys()
    // A write already on its way can recreate a database: repeat until none is left.
    for (let i = 0; i < ROUNDS; i++) {
      const listed = await this.databases()
      const names = new Set([...listed, ...(i ? [] : known)])
      if (!names.size) break
      await Promise.all(
        [...names].map((name) => {
          const request = attempt(() => indexedDB.deleteDatabase(name))
          return request && settled(request)
        }),
      )
    }
    this.wipeKeys()
  }

  private wipeKeys() {
    attempt(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith(`${this.name()}:`)) localStorage.removeItem(key)
    })
  }

  private async databases(): Promise<string[]> {
    try {
      const all = await indexedDB.databases()
      return all
        .flatMap(({ name }) => name ?? [])
        .filter((name) => name.startsWith(`${this.name()}:`))
    } catch {
      return []
    }
  }

  private read(): string | null {
    return attempt(() => localStorage.getItem(this.mark))
  }
}
