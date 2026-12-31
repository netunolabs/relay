import * as React from "react"

import type { ApiRoute } from "../api/protocol.ts"
import { PickOne } from "../timeline/toolbar.tsx"
import {
  type Aim,
  type ApiForm,
  apiAsk,
  cutAsk,
  freezeAsk,
  type Lasting,
  latencyAsk,
  targetOf,
} from "./ask.ts"
import { TroubleCard } from "./trouble.tsx"

const TIMES = [
  { value: "10000", label: "for 10 s" },
  { value: "30000", label: "for 30 s" },
  { value: "120000", label: "for 2 min" },
]

function PickTime({
  value,
  onChange,
  without = "until cleared",
}: {
  value: Lasting
  onChange: (ms: Lasting) => void
  /** What it does with no time limit. */
  without?: string
}) {
  return (
    <PickOne
      label="For how long"
      all={without}
      choices={TIMES}
      value={value === null ? null : String(value)}
      onChange={(ms) => onChange(ms === null ? null : Number(ms))}
    />
  )
}

/** A picker that always has a choice. */
function Pick<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string
  choices: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <PickOne
      label={label}
      choices={choices}
      value={value}
      onChange={(next) => next !== null && onChange(next as T)}
    />
  )
}

const DELAYS = [
  { value: "100", label: "100 ms" },
  { value: "300", label: "300 ms" },
  { value: "1000", label: "1 s" },
  { value: "3000", label: "3 s" },
]

const ROUTES: { value: ApiRoute; label: string }[] = [
  { value: "*", label: "every route" },
  { value: "state", label: "state" },
  { value: "sync", label: "sync" },
  { value: "snapshot", label: "snapshot" },
  { value: "turn", label: "turn" },
]

const HOWS: { value: ApiForm["how"]; label: string }[] = [
  { value: "status", label: "answers an error" },
  { value: "slow", label: "is slow" },
  { value: "lost", label: "saves, and the answer is lost" },
]

const whom = ({ line }: Aim): string =>
  line ? `tab ${line}` : "every tab of the room"

const STATUSES = ["503", "500", "429", "401", "404"].map((value) => ({
  value,
  label: value,
}))

export function Cut({ aim, missing }: { aim: Aim; missing: string | null }) {
  const [time, setTime] = React.useState<Lasting>(null)
  const label = aim.line ? "Cut the tab" : "Cut every tab"
  return (
    <TroubleCard
      isHard
      is="cut"
      missing={missing}
      acts={[{ label, ask: cutAsk(targetOf(aim) ?? {}, time) }]}
    >
      <PickTime value={time} onChange={setTime} without="once" />
    </TroubleCard>
  )
}

export function Freeze({ aim, missing }: { aim: Aim; missing: string | null }) {
  const [time, setTime] = React.useState<Lasting>(30_000)
  const target = targetOf(aim) ?? {}
  return (
    <TroubleCard
      isHard
      is="freeze"
      missing={missing}
      at={whom(aim)}
      acts={[{ label: "Freeze", ask: freezeAsk(target, time) }]}
    >
      <PickTime value={time} onChange={setTime} />
    </TroubleCard>
  )
}

export function Latency({
  aim,
  missing,
}: {
  aim: Aim
  missing: string | null
}) {
  const [ms, setMs] = React.useState("300")
  const [time, setTime] = React.useState<Lasting>(null)
  const target = targetOf(aim) ?? {}
  return (
    <TroubleCard
      is="latency"
      missing={missing}
      at={whom(aim)}
      acts={[{ label: "Delay", ask: latencyAsk(target, Number(ms), time) }]}
    >
      <Pick label="How much" choices={DELAYS} value={ms} onChange={setMs} />
      <PickTime value={time} onChange={setTime} />
    </TroubleCard>
  )
}

export function ApiTrouble() {
  const [form, setForm] = React.useState<ApiForm>({
    ...{ route: "*", how: "status", status: 503, ms: 3_000 },
  })
  const [time, setTime] = React.useState<Lasting>(10_000)
  const change = (part: Partial<ApiForm>) => setForm({ ...form, ...part })
  return (
    <TroubleCard
      is="api"
      acts={[{ label: "Provoke", ask: apiAsk(form, time) }]}
    >
      <Pick
        label="Route"
        choices={ROUTES}
        value={form.route}
        onChange={(route) => change({ route })}
      />
      <Pick
        label="What happens"
        choices={HOWS}
        value={form.how}
        onChange={(how) => change({ how })}
      />
      {form.how === "status" && (
        <Pick
          label="Status"
          choices={STATUSES}
          value={String(form.status)}
          onChange={(status) => change({ status: Number(status) })}
        />
      )}
      {form.how === "slow" && (
        <Pick
          label="How slow"
          choices={DELAYS}
          value={String(form.ms)}
          onChange={(ms) => change({ ms: Number(ms) })}
        />
      )}
      <PickTime value={time} onChange={setTime} />
    </TroubleCard>
  )
}
