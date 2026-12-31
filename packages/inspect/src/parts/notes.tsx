import { IconAlertCircle, IconRefresh } from "@tabler/icons-react"
import { cn } from "cn"
import type * as React from "react"

import { Spinner } from "@/components/ui/ai-chat/activity-motion"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import type { Refused } from "../api/client.ts"
import { useSession } from "../state/react.ts"
import { asSentence } from "./format.ts"

export function Loading({ children = "Reading…" }: { children?: string }) {
  return (
    <div
      role="status"
      className="m-auto flex items-center gap-2 p-6 text-xs text-faint-foreground"
    >
      <Spinner className="size-3.5" />
      {children}
    </div>
  )
}

export function Failed({
  error,
  onRetry,
  className,
}: {
  error: Refused
  onRetry?: () => void
  className?: string
}) {
  return (
    <EmptyState
      role="alert"
      className={className}
      icon={
        <IconAlertCircle className="text-status-danger-text" stroke={1.5} />
      }
      title="Something went wrong"
      description={asSentence(error.message)}
    >
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <IconRefresh />
          Try again
        </Button>
      )}
    </EmptyState>
  )
}

/** The first read of something live: it has not arrived yet, or it failed. */
export function Unread({
  error,
  children,
}: {
  error: Refused | null
  children: string
}) {
  const session = useSession()
  if (!error) return <Loading>{children}</Loading>
  return <Failed error={error} onRetry={() => void session.read()} />
}

export function Section({
  title,
  aside,
  className,
  children,
}: {
  title: React.ReactNode
  aside?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex min-h-6 items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}
