import { IconBolt, IconRefresh } from "@tabler/icons-react"

import { StatusDot } from "@/components/ui/ai-chat/status-dot"
import { Button } from "@/components/ui/button"
import type { Status } from "../api/protocol.ts"
import { Command } from "../parts/command.tsx"
import { whenSaid } from "../parts/format.ts"
import { Prose } from "../parts/prose.tsx"
import { useAddress } from "../state/address.ts"
import { useHas, useLive, useSession } from "../state/react.ts"
import type { LinkState } from "../state/session.ts"
import { ThemeAction } from "./theme.tsx"

const Logo = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4.5">
    <g opacity="0.45">
      <path d="M5 19 19 5" stroke="currentColor" strokeWidth="2" />
      <circle cx="5" cy="19" r="3" fill="currentColor" />
      <circle cx="19" cy="5" r="3" fill="currentColor" />
    </g>
    <circle cx="12" cy="12" r="4.5" fill="currentColor" />
  </svg>
)

const MODE: Record<Status["mode"], string> = {
  none: "Nobody keeps the rooms: only presence and events.",
  embedded: "The relay itself keeps the rooms.",
  api: "Your API keeps the rooms.",
}

function LinkLabel({ link, isCloud }: { link: LinkState; isCloud: boolean }) {
  const [tone, text] =
    link === "open"
      ? (["success", isCloud ? "reading every 30 s" : "live"] as const)
      : (["danger", "not connected"] as const)
  return (
    <span role="status" className="flex items-center gap-1.5 whitespace-nowrap">
      <StatusDot tone={tone} className="size-1.5" />
      {text}
    </span>
  )
}

const CHAOS_BUTTON = "chaos-button"

/** Closing the faults returns the focus to the button that opens them. */
export const focusChaosButton = () =>
  document.getElementById(CHAOS_BUTTON)?.focus()

function ChaosButton() {
  const { place, adjust } = useAddress()
  const count = useLive(({ faults }) => faults.length)
  return (
    <Button
      id={CHAOS_BUTTON}
      variant={place.chaos ? "secondary" : "outline"}
      size="xs"
      aria-pressed={place.chaos}
      onClick={() => adjust({ chaos: !place.chaos })}
    >
      <IconBolt className={count ? "text-status-warning-text" : undefined} />
      Faults
      {count > 0 && (
        <span className="rounded-full bg-status-warning/20 px-1.5 text-[11px] leading-4 text-status-warning-text tabular-nums">
          {count}
          <span className="sr-only"> on</span>
        </span>
      )}
    </Button>
  )
}

export function TopBar({ status }: { status: Status }) {
  const link = useLive((state) => state.link)
  const canProvoke = useHas("chaos")
  const { mode, url, version, at, folder, place } = status
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b bg-sidebar pr-2 pl-3 text-xs text-muted-foreground">
      <h1 className="flex shrink-0 items-center gap-2 text-[13px] font-medium text-foreground">
        <Logo />
        Netuno Relay inspect
      </h1>
      <span className="truncate font-mono text-[11px]" title={folder ?? url}>
        {url}
      </span>
      <span className="font-mono text-[11px]" title={MODE[mode]}>
        {mode}
      </span>
      <span
        className="truncate text-[11px] text-faint-foreground max-lg:hidden"
        title={place === "local" ? `Started ${whenSaid(at)}` : undefined}
      >
        version {version}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <LinkLabel link={link} isCloud={place === "cloud"} />
        <ThemeAction />
        {canProvoke && <ChaosButton />}
      </div>
    </header>
  )
}

export function ProductionStrip({ url }: { url: string }) {
  const hasContent = useHas("content")
  const hasRooms = useHas("rooms")
  return (
    <p className="flex shrink-0 items-center gap-2 border-b border-status-warning/30 bg-status-warning/12 px-3 py-1.5 text-xs text-status-warning-text">
      <StatusDot tone="warning" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <strong className="font-medium">This is production:</strong> {url}.
        Read-only. {hasContent && "Opening the content of a room wakes it."}
        {hasRooms && !hasContent && (
          <Prose>
            The content of the rooms is hidden: use `--content` to show it.
          </Prose>
        )}
      </span>
    </p>
  )
}

export function LostStrip({ isCloud }: { isCloud: boolean }) {
  const session = useSession()
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-status-danger/30 bg-status-danger/12 px-3 py-1.5 text-xs"
    >
      <StatusDot tone="danger" pulse />
      <p className="min-w-60 flex-1">
        <strong className="font-medium">
          {isCloud
            ? "Cloudflare did not answer."
            : "The local relay does not answer."}
        </strong>{" "}
        The screen shows what it had before, and connects again on its own.
      </p>
      {!isCloud && (
        <Command className="w-auto">npx @netunolabs/relay start</Command>
      )}
      <Button variant="outline" size="xs" onClick={() => session.retry()}>
        <IconRefresh />
        Try now
      </Button>
    </div>
  )
}
