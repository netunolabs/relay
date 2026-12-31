/** A few at a time. The rest wait, in the order they arrived. */
export class Queue {
  private running = 0
  private readonly waiting: (() => void)[] = []
  private readonly max: number

  constructor(max: number) {
    this.max = max
  }

  async run<T>(work: () => Promise<T>, first = false): Promise<T> {
    if (this.running < this.max) this.running++
    else
      await new Promise<void>((go) => {
        if (first) this.waiting.unshift(go)
        else this.waiting.push(go)
      })
    try {
      return await work()
    } finally {
      // Whoever finishes hands the slot over directly: nobody can take it in between.
      const next = this.waiting.shift()
      if (next) next()
      else this.running--
    }
  }
}
