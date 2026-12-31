import { IconX } from "@tabler/icons-react"
import * as React from "react"

import { IconAction } from "@/components/ui/ai-chat/icon-action"

/** A list and what was opened from it: beside it if there is room, or below. */
export function Split({
  bar,
  children,
  detail,
}: {
  /** The top of the list. It spans both: beside the detail it would wrap, and the list would move. */
  bar?: React.ReactNode
  children: React.ReactNode
  detail: React.ReactNode
}) {
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      {bar}
      <div className="flex min-h-0 flex-1 flex-col @4xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {detail}
      </div>
    </div>
  )
}

/** What was opened from a list. Esc closes it, from here or from the list. */
export function Detail({
  title,
  note,
  onClose,
  children,
}: {
  title: React.ReactNode
  note?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
}) {
  const box = React.useRef<HTMLElement>(null)
  // The focus goes back to what opened it: the list or, among the people, their row.
  const close = () => {
    const opener = box.current?.parentElement?.querySelector<HTMLElement>(
      '[role="listbox"], [aria-expanded="true"]',
    )
    opener?.focus({ preventScroll: true })
    onClose()
  }
  return (
    <aside
      ref={box}
      aria-label="Details"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return
        event.stopPropagation()
        close()
      }}
      className="flex h-[52%] min-h-0 shrink-0 flex-col border-t bg-background @4xl:h-auto @4xl:w-[min(30rem,46%)] @4xl:border-t-0 @4xl:border-l"
    >
      <header className="flex h-9 shrink-0 items-center gap-2 border-b pr-1.5 pl-3">
        <h2 className="min-w-0 truncate font-mono text-xs font-medium">
          {title}
        </h2>
        <p className="min-w-0 flex-1 truncate text-[11px] text-faint-foreground tabular-nums">
          {note}
        </p>
        <IconAction
          label="Close"
          shortcut="escape"
          icon={IconX}
          size="xs"
          side="left"
          onClick={close}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3 [scrollbar-width:thin]">
        {children}
      </div>
    </aside>
  )
}
