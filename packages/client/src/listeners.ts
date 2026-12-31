/**
 * Whoever listens to something that does not become state. One that throws does not silence the
 * others.
 */
export class Listeners<A extends unknown[]> {
  private readonly all = new Set<(...args: A) => void>()

  add = (listener: (...args: A) => void): (() => void) => {
    this.all.add(listener)
    return () => {
      this.all.delete(listener)
    }
  }

  /** @internal */
  tell(...args: A) {
    for (const listener of [...this.all])
      try {
        listener(...args)
      } catch (e) {
        console.error("relay: a listener failed", e)
      }
  }
}
