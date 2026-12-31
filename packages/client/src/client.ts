import {
  personOf,
  type RelayClientOptions,
  type RoomHost,
  type RoomOptions,
} from "./options.ts"
import { Room } from "./room.ts"
import { Handle } from "./store.ts"
import { Vault } from "./vault.ts"

const GRACE_MS = 3_000

/** The rooms open in this tab. Creating a client opens nothing. */
export class RelayClient implements RoomHost {
  readonly options: RelayClientOptions
  /** Who the tab thinks is signed in: `user:…`. */
  readonly person: string
  /** @internal */
  readonly vault: Vault
  private readonly rooms = new Map<string, Handle<Room>>()
  private readonly renew: (() => void) | undefined

  /** `renew` puts another client in place of this one, after the person signed out. */
  constructor(options: RelayClientOptions, renew?: () => void) {
    this.options = options
    this.renew = renew
    this.person = personOf(options)
    this.vault = new Vault(this.person)
    this.vault.onSealed.add(() => this.expel())
  }

  /** @internal */
  get graceMs(): number {
    return this.options.graceMs ?? GRACE_MS
  }

  /** The room with this name, one per tab. */
  room(id: string, options: RoomOptions = {}): Handle<Room> {
    const known = this.rooms.get(id)
    if (known) return known
    const handle = new Handle(new Room(this, id, options), this.graceMs)
    this.rooms.set(id, handle)
    return handle
  }

  /** @internal */
  hold(room: string) {
    return this.room(room).subscribe(() => {})
  }

  /**
   * Opens again the rooms that stopped for good, and leaves the others alone. Call it when the
   * person signs in again.
   */
  retry = () => {
    if (!this.vault.isOpen) return this.renew?.()
    for (const { it } of this.rooms.values()) it.retry()
  }

  close() {
    for (const handle of this.rooms.values()) {
      handle.it.closeBlocks()
      handle.close()
    }
    this.vault.unwatch()
  }

  private expel() {
    for (const { it } of this.rooms.values()) it.expel()
  }

  /**
   * The person signed out: closes everything, keeps nothing and deletes their data from this
   * browser, in every tab. To open rooms again, create another client.
   */
  signOut = async () => {
    this.vault.seal()
    const names = [...this.rooms.values()].flatMap(({ it }) => it.databases())
    this.expel()
    await this.vault.wipe([this.vault.name("unmerged"), ...names])
  }
}
