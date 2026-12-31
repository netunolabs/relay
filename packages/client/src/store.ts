import type { SaveStatus } from "./status.ts"

/** What `useSyncExternalStore` asks for. `get` returns the same object until something changes. */
export interface Store<S> {
  subscribe(listener: () => void): () => void
  get(): S
}

/** Whether every field of `b` is the same in `a`. */
export const isSame = <T extends object>(a: T, b: T) =>
  (Object.keys(b) as (keyof T)[]).every((key) => Object.is(a[key], b[key]))

export class State<S extends object> implements Store<S> {
  private readonly listeners = new Set<() => void>()
  private value: S

  constructor(value: S) {
    this.value = value
  }

  get = (): S => this.value

  /** Tells the listeners only if a field changed. */
  set(value: S) {
    if (isSame(this.value, value)) return
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

/** A room, or a block of it. It starts stopped, and can open and close many times. */
export interface Openable<S extends object = object> extends Store<S> {
  /** @internal It stopped for good: only opening it again brings it back. */
  readonly isStopped: boolean
  /** @internal What is left to save, if it saves anything. */
  readonly save?: SaveStatus
  /** @internal */
  open(): void
  /** @internal */
  close(): void
}

/** Something used by many places on the screen: the first opens it, and the last closes it. */
export class Handle<T extends Openable> {
  readonly it: T
  private readonly graceMs: number
  private users = 0
  /** @internal */
  isOpen = false
  private leaving: ReturnType<typeof setTimeout> | undefined

  /** @internal */
  constructor(it: T, graceMs: number) {
    this.it = it
    this.graceMs = graceMs
  }

  /** @internal Open only because of the wait: nobody uses it any more. */
  get isLeaving(): boolean {
    return this.isOpen && !this.users
  }

  get = () => this.it.get() as ReturnType<T["get"]>

  // React's strict mode enters, leaves and enters again: closing at once would spend a ticket each
  // time.
  subscribe = (listener: () => void) => {
    clearTimeout(this.leaving)
    if (!this.users++) this.retry()
    const leave = this.it.subscribe(listener)
    if (!this.isOpen) {
      this.isOpen = true
      this.it.open()
    }
    let gone = false
    return () => {
      leave()
      if (gone) return
      gone = true
      if (--this.users) return
      this.leaving = setTimeout(() => this.close(), this.graceMs)
    }
  }

  /** @internal Opens again what stopped for good. Otherwise it does nothing. */
  retry() {
    if (!this.isOpen || !this.it.isStopped) return
    this.it.close()
    this.it.open()
  }

  /** @internal */
  close() {
    clearTimeout(this.leaving)
    if (!this.isOpen) return
    this.isOpen = false
    this.it.close()
  }
}
