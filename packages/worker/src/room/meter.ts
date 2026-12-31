interface Bucket {
  messages: number
  bytes: number
  at: number
}

export interface Rates {
  messages: number
  bytes: number
}

const BURST_S = { messages: 5, bytes: 80 }

// A 3-byte message also wakes the room: without a minimum, a flood of them would never reach the
// limit.
const MIN_BYTES = 256

/** The rate of each person, in two buckets. Tells which one ran out. */
export class Meter {
  // In memory only: a room sleeps after 10 s of silence, and by then the bucket is almost full.
  private readonly buckets = new Map<string, Bucket>()
  private readonly rates: Rates

  constructor(rates: Rates) {
    this.rates = rates
  }

  take(person: string, bytes: number, now = Date.now()): keyof Rates | null {
    const b = this.bucketOf(person, now)
    const cost = Math.max(bytes, MIN_BYTES)
    if (b.bytes < cost) return "bytes"
    // The volume counts even for an ignored message: for free, a flood of presence would never
    // close the connection.
    b.bytes -= cost
    if (b.messages < 1) return "messages"
    b.messages -= 1
    return null
  }

  /** Charges after the fact, even without a balance: the person owes it, and waits. */
  owe(person: string, bytes: number, now = Date.now()) {
    this.bucketOf(person, now).bytes -= bytes
  }

  /** Whether their next message would already be refused for its volume. */
  isOut(person: string, now = Date.now()): boolean {
    return this.bucketOf(person, now).bytes < MIN_BYTES
  }

  private bucketOf(person: string, now: number): Bucket {
    const { messages, bytes } = this.rates
    const full = {
      messages: messages * BURST_S.messages,
      bytes: bytes * BURST_S.bytes,
    }
    const b = this.buckets.get(person) ?? { ...full, at: now }
    const elapsed = Math.max(0, now - b.at) / 1000
    b.messages = Math.min(full.messages, b.messages + elapsed * messages)
    b.bytes = Math.min(full.bytes, b.bytes + elapsed * bytes)
    b.at = now
    this.buckets.set(person, b)
    return b
  }
}
