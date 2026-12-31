import type { Fault } from "../inspect/protocol.ts"
import { Problem } from "../problem.ts"

interface Active {
  fault: Fault
  undo: () => void
  timer: ReturnType<typeof setTimeout> | undefined
}

/** The faults still on, and how to clear each one. */
export class ActiveFaults {
  private readonly active = new Map<string, Active>()
  private readonly listeners = new Set<() => void>()
  private count = 0

  /** Oldest first. */
  get all(): Fault[] {
    return [...this.active.values()].map(({ fault }) => fault)
  }

  changed(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Records a fault that has already started. Without `ms`, it stays on until someone clears it. */
  add(
    about: Omit<Fault, "id" | "until">,
    ms: number | undefined,
    undo: () => void,
  ): string {
    const id = `f${++this.count}`
    const until = ms === undefined ? null : Date.now() + ms
    const timer =
      ms === undefined ? undefined : setTimeout(() => this.end(id), ms).unref()
    this.active.set(id, { fault: { ...about, id, until }, undo, timer })
    this.tell()
    return id
  }

  /** Clears one. Doing it again does nothing. */
  end(id: string) {
    const one = this.active.get(id)
    if (!one) return
    this.active.delete(id)
    clearTimeout(one.timer)
    one.undo()
    this.tell()
  }

  /** Clears one, or all of them. Returns how many. */
  clear(id?: string): number {
    if (id !== undefined && !this.active.has(id))
      throw new Problem(`there is no fault ${id}: it may have ended already`)
    const ids = id === undefined ? [...this.active.keys()] : [id]
    for (const one of ids) this.end(one)
    return ids.length
  }

  private tell() {
    for (const listener of this.listeners) listener()
  }
}
