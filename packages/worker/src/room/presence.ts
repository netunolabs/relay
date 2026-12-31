import type { Here, PeopleFrame } from "@netunolabs/relay-contract"

export interface PresenceHost {
  people(): Here[]
  broadcast(frame: string): void
}

/**
 * Who is in the room and what each one publishes, in frames: 200 people entering together
 * become a few sends to each one, and not 200.
 */
export class Presence {
  private readonly changed = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly host: PresenceHost
  private readonly everyMs: number

  constructor(host: PresenceHost, everyMs: number) {
    this.host = host
    this.everyMs = everyMs
  }

  /** This connection entered, left or published something. */
  touch(id: string) {
    this.changed.add(id)
    this.timer ??= setTimeout(() => this.flush(), this.everyMs)
  }

  // What counts is the state right now, and not the one of each change: ten moves in one frame are
  // only one.
  private flush() {
    this.timer = null
    const people = this.host.people()
    const here = new Set(people.map((p) => p.id))
    const frame: PeopleFrame = {
      t: "people",
      set: people.filter((p) => this.changed.has(p.id)),
      gone: [...this.changed].filter((id) => !here.has(id)),
    }
    this.changed.clear()
    if (people.length) this.host.broadcast(JSON.stringify(frame))
  }
}
