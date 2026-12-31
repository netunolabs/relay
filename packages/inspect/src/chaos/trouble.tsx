import type * as React from "react"

import { StatusDot } from "@/components/ui/ai-chat/status-dot"
import { Button } from "@/components/ui/button"
import type { ChaosAsk } from "../api/protocol.ts"
import { Prose } from "../parts/prose.tsx"
import { useLive } from "../state/react.ts"
import { Said } from "./active.tsx"
import { CATALOG, type Trouble } from "./catalog.ts"
import { useProvoke } from "./use-provoke.ts"

export interface Act {
  label: string
  ask: ChaosAsk
}

export function TroubleCard({
  is,
  acts,
  missing,
  at,
  isHard = false,
  children,
}: {
  is: Trouble
  acts: readonly Act[]
  /** What is still to pick before it can be provoked. */
  missing?: string | null | undefined
  /** What it hits, when the button does not say it. */
  at?: string | undefined
  /** Whether it cuts people off. */
  isHard?: boolean
  /** Its settings. */
  children?: React.ReactNode
}) {
  const { name, does, cloud, unlike } = CATALOG[is]
  const { provoke, isBusy, said } = useProvoke()
  const isOn = useLive(({ faults }) => faults.some((fault) => fault.do === is))
  return (
    <article className="flex flex-col gap-1.5 border-b border-border-subtle px-3 py-3 text-xs leading-[18px] last:border-b-0">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium">
        {name}
        {isOn && (
          <span className="flex items-center gap-1 text-[11px] font-normal text-status-warning-text">
            <StatusDot tone="warning" className="size-1.5" />
            on
          </span>
        )}
      </h4>
      <p className="text-muted-foreground">
        <Prose>{does}</Prose>
      </p>
      {children && (
        <div className="flex flex-wrap items-center gap-1.5">{children}</div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {acts.map(({ label, ask }) => (
          <Button
            key={label}
            size="xs"
            variant="outline"
            className={isHard ? "text-status-danger-text" : undefined}
            disabled={Boolean(missing)}
            aria-disabled={isBusy || undefined}
            onClick={() => provoke(ask)}
          >
            {label}
          </Button>
        ))}
        {(missing || at) && (
          <span className="text-faint-foreground">{missing || at}</span>
        )}
      </div>
      <Said said={said} />
      <p className="text-[11px] leading-4 text-faint-foreground">
        <span className="text-muted-foreground">In the cloud:</span>{" "}
        <Prose>{cloud}</Prose>
        <br />
        <span className="text-muted-foreground">What differs:</span>{" "}
        <Prose>{unlike}</Prose>
      </p>
    </article>
  )
}
