import { IconEye, IconRefresh } from "@tabler/icons-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { Heat } from "../api/protocol.ts"
import { asSentence, formatClock } from "../parts/format.ts"
import { isQuiet } from "../parts/quiet.ts"
import type { Asked } from "../state/ask.ts"
import { useHas, useIsCloud, useLive, useSession } from "../state/react.ts"
import type { State } from "../state/session.ts"

/** After a change: read soon, and again when the delivery is done. */
const AFTER_MS = { soon: 300, late: 3_000 }

const NOW: Record<Heat, string> = {
  hot: "It is awake now, and will take longer to sleep.",
  asleep: "It is asleep now.",
  cold: "It went cold, and will load everything from whoever keeps it.",
}

/** The last frame that changes something in a room, and the last delivery, which ends without a frame. */
const lastIn =
  (room: string) =>
  ({ frames, calls }: State): string => {
    const frame = frames.rows.findLast(
      (row) => row.room === room && !isQuiet(row),
    )
    const sync = calls.rows.findLast(
      ({ room: at, route, totalMs }) =>
        at === room && route === "sync" && totalMs !== null,
    )
    return `${frame?.n} ${sync?.n}`
  }

/** Reads again when something goes through the room. An idle room can still sleep. */
function useFollow(room: string, isOn: boolean, again: () => void) {
  const last = useLive(lastIn(room))
  const soon = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const late = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `last` tells that something went through.
  React.useEffect(() => {
    if (!isOn) return
    soon.current ??= setTimeout(() => {
      soon.current = undefined
      again()
    }, AFTER_MS.soon)
    clearTimeout(late.current)
    late.current = setTimeout(again, AFTER_MS.late)
  }, [last, isOn, again])
  React.useEffect(() => {
    if (!isOn) return
    return () => {
      clearTimeout(soon.current)
      clearTimeout(late.current)
      soon.current = undefined
    }
  }, [isOn])
}

/** Coming back to a part someone asked for reads it again only if the room is hot: else it would wake it unasked. */
export function useWake(room: string, part: string, heat: Heat) {
  const { asked } = useSession()
  const key = `${room} ${part}`
  const [isAsked, setAsked] = React.useState(
    () => heat === "hot" && asked.has(key),
  )
  const ask = () => {
    asked.add(key)
    setAsked(true)
  }
  return { isAsked, ask }
}

/** Before a read: warns that it wakes the room, and waits for someone to ask. */
export function WakeNotice({
  what,
  heat,
  onAsk,
}: {
  /** What will be read: `the presence`. */
  what: string
  heat: Heat
  onAsk: () => void
}) {
  const isCloud = useIsCloud()
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-surface-recessed px-3 py-2 text-xs">
      <p className="min-w-60 flex-1 text-muted-foreground">
        <span className="font-medium text-foreground">
          Reading {what} wakes the room.
        </span>{" "}
        {isCloud ? "The metrics do not say if it is asleep now." : NOW[heat]}
      </p>
      <Button variant="raised" size="xs" onClick={onAsk}>
        <IconEye />
        Read {what}
      </Button>
    </div>
  )
}

/** After a read: when it was, and how to read again. */
export function WakeBar({
  room,
  what,
  reads,
}: {
  room: string
  what: string
  reads: readonly Asked<unknown>[]
}) {
  const [isOn, setOn] = React.useState(false)
  const canFollow = useHas("frames")
  const latest = React.useRef(reads)
  latest.current = reads
  const again = React.useCallback(() => {
    for (const read of latest.current) read.again()
  }, [])
  useFollow(room, isOn, again)
  const at = Math.max(0, ...reads.map((read) => read.at ?? 0))
  const isLoading = reads.some((read) => read.isLoading)
  // A part that was never read shows the error in its own place.
  const failed = reads.find(({ data, error }) => data && error)?.error
  const id = React.useId()
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground">
      <p className="flex-1 tabular-nums" role="status">
        {at
          ? `Read at ${formatClock(at)}`
          : isLoading
            ? `Reading ${what}…`
            : `Could not read ${what}`}
        {failed && (
          <span className="text-status-danger-text">
            . Reading again failed: {asSentence(failed.message)}
          </span>
        )}
      </p>
      {canFollow && (
        <span
          className="flex items-center gap-2"
          title="Reads again after each frame that changes something, and after each delivery. The room stays awake while something is going on."
        >
          <span id={id}>Follow</span>
          <Switch
            checked={isOn}
            onCheckedChange={setOn}
            aria-labelledby={id}
            className="scale-90"
          />
        </span>
      )}
      <Button
        variant="ghost"
        size="xs"
        onClick={again}
        aria-disabled={isLoading || undefined}
      >
        <IconRefresh />
        Read again
      </Button>
    </div>
  )
}
