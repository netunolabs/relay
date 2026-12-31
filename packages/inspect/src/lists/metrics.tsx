import { IconChartBar } from "@tabler/icons-react"
import * as React from "react"

import { EmptyState } from "@/components/ui/empty-state"
import { api } from "../api/client.ts"
import type { MetricRow } from "../api/protocol.ts"
import { formatAgo, formatCount, formatMs } from "../parts/format.ts"
import { Failed, Loading } from "../parts/notes.tsx"
import { useAsk } from "../state/ask.ts"
import { useLive } from "../state/react.ts"

const EVERY_MS = { local: 2_000, cloud: 30_000 }

/** What each measure of the Worker means. The keys are those of its `measure`. */
const ABOUT: Record<string, string> = {
  admit: "Someone tried to enter",
  left: "Someone left, and how long they stayed",
  load: "The room asked whoever keeps it for a block",
  sync: "A delivery to whoever keeps the room",
  snapshot: "A snapshot of the doc went to whoever keeps the room",
  turn: "An agent answered",
  wait: "Calls waiting for an agent",
  gauge:
    "How many are in the room, and how long the oldest delivery has waited",
  kick: "A kick",
  "alarm-late": "An alarm that fired late",
  objects: "The objects kept, by class. The sum is of those with data",
}

/** What is not a problem. `left` carries the code that closed the connection. */
const GOOD = new Set([
  ...["open", "stored", "done", "silent", "stopped"],
  ...["1000", "1001", "1005"],
])

function Outcomes({ of, outcomes }: Pick<MetricRow, "of" | "outcomes">) {
  const isGood = (name: string) => of === "objects" || GOOD.has(name)
  const named = Object.entries(outcomes).filter(([name]) => name)
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
      {named.map(([name, times]) => (
        <li key={name}>
          <span className={isGood(name) ? "" : "text-status-warning-text"}>
            {name}
          </span>{" "}
          <span className="text-faint-foreground tabular-nums">
            {formatCount(times)}
          </span>
        </li>
      ))}
    </ul>
  )
}

const number = "px-2 py-2 text-right whitespace-nowrap tabular-nums last:pr-3"
const HEAD = [
  ["Measure", ""],
  ["Times", "text-right"],
  ["Sum", "text-right"],
  ["Mean", "text-right"],
  ["Longest", "text-right"],
  ["Oldest", "text-right"],
  ["Outcome", ""],
  ["Last", "text-right"],
]

function Row({ metric }: { metric: MetricRow }) {
  const { of, times, count, ms, age, outcomes, at } = metric
  const isTimed = ms.most > 0
  // Each `gauge` counts who is in the room at that moment: their sum is not a number of people.
  const isSummed = count > 0 && of !== "gauge"
  return (
    <tr className="border-b border-border-subtle align-baseline">
      <th scope="row" className="px-3 py-2 text-left font-normal">
        <span className="font-mono">{of}</span>
        <span className="block text-[11px] text-faint-foreground">
          {ABOUT[of]}
        </span>
      </th>
      <td className={number}>{formatCount(times)}</td>
      <td className={number}>{isSummed ? formatCount(count) : ""}</td>
      <td className={number}>{isTimed ? formatMs(ms.mean) : ""}</td>
      <td className={number}>{isTimed ? formatMs(ms.most) : ""}</td>
      <td className={number}>{age ? formatMs(age) : ""}</td>
      <td className="px-2 py-2">
        <Outcomes of={of} outcomes={outcomes} />
      </td>
      <td className={`${number} text-faint-foreground`}>{formatAgo(at)}</td>
    </tr>
  )
}

export function Metrics() {
  const place = useLive(({ status }) => status?.place ?? "local")
  const { data, error, again } = useAsk("metrics", (signal) =>
    api.metrics(signal),
  )
  React.useEffect(() => {
    const timer = setInterval(again, EVERY_MS[place])
    return () => clearInterval(timer)
  }, [again, place])
  if (!data)
    return error ? <Failed error={error} onRetry={again} /> : <Loading />
  if (!data.metrics.length)
    return (
      <EmptyState
        icon={<IconChartBar stroke={1.5} />}
        title="Nothing measured yet"
        description="When someone enters a room, the measures of the Worker show up here, summed by type."
      />
    )
  return (
    <div className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
      <table className="w-full min-w-2xl text-xs">
        <thead className="sticky top-0 bg-background">
          <tr className="border-b text-[11px] text-faint-foreground">
            {HEAD.map(([name, side]) => (
              <th
                key={name}
                scope="col"
                className={`h-7 px-2 text-left font-normal whitespace-nowrap first:pl-3 last:pr-3 ${side}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.metrics.map((metric) => (
            <Row key={metric.of} metric={metric} />
          ))}
        </tbody>
      </table>
    </div>
  )
}
