import { colorOf } from "@netunolabs/relay-client"
import { usePresence, useRoom } from "@netunolabs/relay-client/react"
import type { PointerEvent, ReactNode } from "react"

/**
 * Shares where this tab's pointer is and draws those of the other tabs. The client sends at the
 * right pace: call it on every move.
 */
export function Cursors({ children }: { children: ReactNode }) {
  const room = useRoom()
  const follow = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    // As a fraction of the width: the other person's window may have another size.
    const x = (e.clientX - box.left) / box.width
    room.share({ cursor: { x, y: e.clientY - box.top } })
  }
  const hide = () => room.share({ cursor: null })
  return (
    <main onPointerMove={follow} onPointerLeave={hide} onPointerCancel={hide}>
      {children}
      <Others />
    </main>
  )
}

/** The pointer each of the other tabs shares. One that shares none is not in the list. */
function Others() {
  return usePresence("cursor").map(({ id, person, value }) => {
    const color = colorOf(person.id)
    const at = `translate(${value.x * 100}%, ${value.y}px)`
    return (
      <div
        key={id}
        className="cursor"
        style={{ transform: at }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 16 18" fill={color} aria-hidden="true">
          <path d="M1 1l13.5 7.2-6 1.5-3.2 5.6z" />
        </svg>
        <span style={{ background: color }}>{person.name}</span>
      </div>
    )
  })
}
