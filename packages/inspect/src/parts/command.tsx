import { cn } from "cn"

import { CopyAction } from "@/components/ui/ai-chat/icon-action"

export function Command({
  children,
  className,
}: {
  children: string
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 items-start gap-1 rounded-lg border bg-surface-recessed py-1 pr-1 pl-3 text-left",
        className,
      )}
    >
      <pre className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-xs leading-4 text-foreground [scrollbar-width:thin]">
        {children}
      </pre>
      <CopyAction
        text={children}
        size="xs"
        label="Copy"
        copiedLabel="Copied"
        errorAnnouncement="Could not copy"
        side="left"
      />
    </div>
  )
}
