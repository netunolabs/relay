import { IconX } from "@tabler/icons-react"

import { IconAction } from "@/components/ui/ai-chat/icon-action"
import { StatusDot } from "@/components/ui/ai-chat/status-dot"
import { Button } from "@/components/ui/button"
import type { Fault } from "../api/protocol.ts"
import { formatMs } from "../parts/format.ts"
import { useNow } from "../parts/now.ts"
import { useLive } from "../state/react.ts"
import { type Provoked, useProvoke } from "./use-provoke.ts"

export function Said({ said }: Pick<Provoked, "said">) {
  return (
    <p
      role="status"
      className={
        said?.isBad ? "text-status-danger-text" : "text-status-success-text"
      }
    >
      {said?.text}
    </p>
  )
}

/** This clock ticks once a second: rounding up would say 11 s for a fault of 10. */
export function leftOf({ until }: Pick<Fault, "until">, now: number): string {
  if (until === null) return "until someone clears it"
  const seconds = Math.floor((until - now) / 1_000)
  return seconds > 0 ? `for ${formatMs(seconds * 1_000)} more` : "ending"
}

export function Active() {
  const faults = useLive((state) => state.faults)
  const now = useNow(1_000)
  const { provoke, isBusy, said } = useProvoke()
  if (!faults.length)
    return (
      <div className="border-b px-3 py-2.5 text-xs text-faint-foreground">
        No faults are on.
        <Said said={said} />
      </div>
    )
  return (
    <section
      aria-label="On now"
      className="flex flex-col gap-1.5 border-b bg-status-warning/8 px-3 py-2.5 text-xs"
    >
      <div className="flex items-center gap-2">
        <h3 className="flex-1 font-medium">On now</h3>
        <Button
          variant="ghost"
          size="xs"
          aria-disabled={isBusy || undefined}
          onClick={() => provoke({ do: "clear" })}
        >
          Clear all
        </Button>
      </div>
      <ul className="flex flex-col gap-1">
        {faults.map((fault) => (
          <li key={fault.id} className="flex items-start gap-2">
            <StatusDot tone="warning" className="mt-1.5 size-1.5" />
            <p className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">
              {fault.about},{" "}
              <span className="text-faint-foreground tabular-nums">
                {leftOf(fault, now)}
              </span>
            </p>
            <IconAction
              label={`Clear: ${fault.about}`}
              tooltip="Clear"
              icon={IconX}
              size="xs"
              side="left"
              disabled={isBusy}
              onClick={() => provoke({ do: "clear", fault: fault.id })}
            />
          </li>
        ))}
      </ul>
      <Said said={said} />
    </section>
  )
}
