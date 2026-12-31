import { cn } from "cn"

import type { Heat, RoomRow } from "../api/protocol.ts"
import { useIsCloud } from "../state/react.ts"

interface Said {
  name: string
  about: string
  dot: string
}

const EMPTY = "inset-ring-[1.5px] inset-ring-faint-foreground"

const HEAT: Record<Heat, Said> = {
  hot: {
    name: "hot",
    about: "In memory: it answers right away.",
    dot: "bg-status-success",
  },
  asleep: {
    name: "asleep",
    about:
      "Only on disk, with its connections open. The next message wakes it.",
    dot: "bg-status-info",
  },
  cold: {
    name: "cold",
    about: "It deleted its copy. Only whoever keeps it has one.",
    dot: EMPTY,
  },
}

/** What the metrics know: how many were in the room, not whether it is asleep. */
const CLOUD: Record<"full" | "empty", Said> = {
  full: {
    name: "with people",
    about: "Someone was in it at the last measure.",
    dot: "bg-status-success",
  },
  empty: {
    name: "empty",
    about: "Nobody was in it at the last measure.",
    dot: EMPTY,
  },
}

export function useHeat({
  heat,
  connections,
}: Pick<RoomRow, "heat" | "connections">): Said {
  if (useIsCloud()) return connections ? CLOUD.full : CLOUD.empty
  return HEAT[heat]
}

/** Only the color: the name is written next to it. */
export function HeatDot({ dot }: Pick<Said, "dot">) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 shrink-0 rounded-full", dot)}
    />
  )
}
