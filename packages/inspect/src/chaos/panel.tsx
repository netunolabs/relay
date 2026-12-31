import { IconBolt, IconX } from "@tabler/icons-react"
import * as React from "react"

import { IconAction } from "@/components/ui/ai-chat/icon-action"
import type { ChaosAsk, LineRow } from "../api/protocol.ts"
import { useAddress } from "../state/address.ts"
import { useLive } from "../state/react.ts"
import { PickOne } from "../timeline/toolbar.tsx"
import { Active } from "./active.tsx"
import type { Aim } from "./ask.ts"
import { ApiTrouble, Cut, Freeze, Latency } from "./cards.tsx"
import { NOT_HERE } from "./catalog.ts"
import { TroubleCard } from "./trouble.tsx"

const NO_ROOM = "Pick the room, at the top."

const tabName = ({ id, name, person }: LineRow) =>
  `${name ?? person ?? "?"} (${id})`

/** A tab that dropped stays the target: letting go of it would aim the next fault at every tab. */
function useAim(): [Aim, (aim: Partial<Aim>) => void] {
  const { place, adjust } = useAddress()
  const [picked, setPicked] = React.useState<string | null>(null)
  const lines = useLive((state) => state.lines)
  const { aim: line } = place
  const aimed = lines.find(({ id }) => id === line)
  const room = place.room ?? aimed?.room ?? picked
  const change = (aim: Partial<Aim>) => {
    if (aim.room !== undefined) setPicked(aim.room)
    if (aim.line !== undefined) adjust({ aim: aim.line })
  }
  return [{ room, line }, change]
}

/** What is missing before a fault can hit a tab. */
function missingTab({ room, line }: Aim, lines: readonly LineRow[]) {
  if (!room) return NO_ROOM
  const tabs = lines.filter((it) => it.room === room)
  if (!tabs.length) return "This room has no tabs."
  if (!line || tabs.some(({ id }) => id === line)) return null
  const isElsewhere = lines.some(({ id }) => id === line)
  return `Tab ${line} ${isElsewhere ? "is in another room" : "dropped"}. Pick another one, at the top.`
}

function AimPicker({
  aim,
  onChange,
}: {
  aim: Aim
  onChange: (aim: Partial<Aim>) => void
}) {
  const { place } = useAddress()
  const rooms = useLive((state) => state.rooms) ?? []
  const lines = useLive((state) => state.lines)
  const tabs = lines
    .filter(({ room }) => room === aim.room)
    .map((line) => ({ value: line.id, label: tabName(line) }))
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2 text-xs text-muted-foreground">
      {place.room ? (
        <span className="min-w-0 truncate">
          In <span className="font-mono text-foreground">{place.room}</span>
        </span>
      ) : (
        <PickOne
          label="In which room"
          all="Pick the room"
          choices={rooms.flatMap(({ room }) => (room ? { value: room } : []))}
          value={aim.room}
          onChange={(room) => onChange({ room, line: null })}
        />
      )}
      {aim.room && (
        <PickOne
          label="In which tab"
          all="every tab of the room"
          choices={tabs}
          value={aim.line}
          onChange={(line) => onChange({ line })}
        />
      )}
    </div>
  )
}

function Group({
  title,
  note,
  children,
}: {
  title: string
  note: string
  children: React.ReactNode
}) {
  return (
    <section className="border-b">
      <div className="sticky top-0 z-1 border-b bg-sidebar px-3 py-2">
        <h3 className="text-xs font-medium">{title}</h3>
        <p className="text-[11px] text-faint-foreground">{note}</p>
      </div>
      {children}
    </section>
  )
}

const DELAY_ALARM_MS = 30_000

function alarmActs(room: string) {
  const alarm = { do: "alarm", room } as const
  return [
    { label: "Lose", ask: { ...alarm, how: "lose" } },
    {
      label: "Delay 30 s",
      ask: { ...alarm, how: "delay", ms: DELAY_ALARM_MS },
    },
    { label: "Fire now", ask: { ...alarm, how: "hurry" } },
  ] satisfies { label: string; ask: ChaosAsk }[]
}

/** Esc on an open picker closes the picker only, and the picker hears it after the panel. */
const isPicking = (panel: Element) =>
  panel.querySelector('[role="combobox"][aria-expanded="true"]') !== null

export function ChaosPanel({ onClose }: { onClose: () => void }) {
  const [aim, setAim] = useAim()
  const room = aim.room ?? ""
  const noRoom = aim.room ? null : NO_ROOM
  const lines = useLive((state) => state.lines)
  const noTab = missingTab(aim, lines)
  const box = React.useRef<HTMLElement>(null)
  React.useEffect(() => {
    // On a page that opens with the faults, nobody pressed anything: leave the focus alone.
    if (document.activeElement !== document.body) box.current?.focus()
  }, [])
  return (
    <aside
      ref={box}
      tabIndex={-1}
      aria-label="Faults"
      className="absolute inset-y-0 right-0 z-10 flex w-84 shrink-0 flex-col border-l bg-sidebar shadow-lg -outline-offset-2 outline-ring focus-visible:outline-2 lg:static lg:shadow-none"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isPicking(event.currentTarget)) onClose()
      }}
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b pr-1.5 pl-3">
        <IconBolt aria-hidden="true" className="size-4 text-icon" />
        <h2 className="flex-1 text-[13px] font-medium">Faults</h2>
        <IconAction
          label="Close the faults"
          tooltip="Close"
          icon={IconX}
          size="xs"
          side="left"
          onClick={onClose}
        />
      </header>
      <Active />
      <AimPicker aim={aim} onChange={setAim} />
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        <Group
          title="Nobody is disconnected"
          note="Whoever is in the room stays in it."
        >
          <TroubleCard
            is="hibernate"
            missing={noRoom}
            acts={[{ label: "Hibernate", ask: { do: "hibernate", room } }]}
          />
          <Latency aim={aim} missing={noTab} />
          <ApiTrouble />
          <TroubleCard is="alarm" missing={noRoom} acts={alarmActs(room)} />
          <TroubleCard
            is="deploy"
            acts={[
              {
                label: "Hibernate every room",
                ask: { do: "deploy", immediate: false },
              },
            ]}
          />
        </Group>
        <Group
          title="People are disconnected"
          note="The connection drops, and the app has to come back on its own."
        >
          <Cut aim={aim} missing={noTab} />
          <Freeze aim={aim} missing={noTab} />
          <TroubleCard
            isHard
            is="crash"
            missing={noRoom}
            acts={[{ label: "Crash the room", ask: { do: "crash", room } }]}
          />
          <TroubleCard
            isHard
            is="cool"
            missing={noRoom}
            acts={[{ label: "Cool the room down", ask: { do: "cool", room } }]}
          />
          <TroubleCard
            isHard
            is="immediate"
            acts={[
              {
                label: "Restart the relay",
                ask: { do: "deploy", immediate: true },
              },
            ]}
          />
        </Group>
        <p className="px-3 py-3 text-[11px] leading-4 text-faint-foreground">
          {NOT_HERE}
        </p>
      </div>
    </aside>
  )
}
