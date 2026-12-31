import type { AppPerson } from "@netunolabs/relay-client/react"
import { colorOf } from "./visit.ts"

export function Avatar({ person }: { person: AppPerson }) {
  const isAway = person.connections.every((c) => c.presence.isAway)
  return (
    <span
      className="avatar"
      data-away={isAway}
      style={{ background: colorOf(person.id) }}
    >
      {person.name.slice(0, 2)}
    </span>
  )
}
