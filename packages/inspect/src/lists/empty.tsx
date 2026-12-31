import {
  IconArrowsExchange,
  IconFilterOff,
  IconListDetails,
  IconPlugConnected,
} from "@tabler/icons-react"

import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Command } from "../parts/command.tsx"
import { whenSaid } from "../parts/format.ts"
import { useIsCloud, useLive } from "../state/react.ts"

export function NoMatch({
  onClear,
  since,
}: {
  onClear: () => void
  /** The time of the oldest row, in a list that does not have them all. */
  since: number | null
}) {
  return (
    <EmptyState
      icon={<IconFilterOff stroke={1.5} />}
      title="Nothing passes these filters"
      description={
        since === null
          ? "There are rows here, but none match."
          : `None match since the start of the list, ${whenSaid(since)}. There are older ones, which are not in it.`
      }
    >
      <Button variant="outline" size="sm" onClick={onClear}>
        Clear the filters
      </Button>
    </EmptyState>
  )
}

export function NoFrames({ room }: { room: string | null }) {
  return (
    <EmptyState
      icon={<IconArrowsExchange stroke={1.5} />}
      title={room ? "Nothing went through this room yet" : "No frames yet"}
      description="Each frame shows up here right away, in both directions, as soon as a tab enters. Frames from before the relay last started are not kept."
    />
  )
}

/** The metrics of the cloud take minutes to show up, and are gone after a day. */
const NOTHING_IN_A_DAY =
  "The screen shows the last 24 h, and what just happened takes a few minutes to arrive."

export function NoCalls() {
  const mode = useLive(({ status }) => status?.mode)
  const isCloud = useIsCloud()
  if (isCloud)
    return (
      <EmptyState
        icon={<IconPlugConnected stroke={1.5} />}
        title="No calls"
        description={NOTHING_IN_A_DAY}
      />
    )
  if (mode === "api")
    return (
      <EmptyState
        icon={<IconPlugConnected stroke={1.5} />}
        title="The relay has not called your API yet"
        description="It calls when someone opens a doc or a conversation, and after each change."
      />
    )
  return (
    <EmptyState
      icon={<IconPlugConnected stroke={1.5} />}
      title="This relay does not call an API"
      description={`In ${mode ?? "embedded"} mode, only the answers of the agents go through here. To see the calls to your API, start the relay with it:`}
      className="max-w-md"
    >
      <Command>
        npx @netunolabs/relay start --api http://localhost:3000/internal/relay
      </Command>
    </EmptyState>
  )
}

export function NoLogs() {
  const isCloud = useIsCloud()
  return (
    <EmptyState
      icon={<IconListDetails stroke={1.5} />}
      title={isCloud ? "No logs" : "The Worker has not said anything yet"}
      description={
        isCloud
          ? NOTHING_IN_A_DAY
          : "Its events show up here: who was refused, what was not delivered, what failed."
      }
    />
  )
}
