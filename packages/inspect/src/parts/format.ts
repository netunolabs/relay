const count = new Intl.NumberFormat("en")
const tenth = new Intl.NumberFormat("en", { maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat("en", {
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
})
const fine = new Intl.DateTimeFormat("en", {
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
})
const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" })

const isToday = (at: number, now: number): boolean =>
  new Date(at).toDateString() === new Date(now).toDateString()

export const formatCount = (n: number): string => count.format(n)

/** With the word in the singular or the plural: `1 tab`, `2 tabs`. */
export const formatMany = (n: number, one: string, many: string): string =>
  `${formatCount(n)} ${n === 1 ? one : many}`

export function formatBytes(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${tenth.format(bytes / 1_000)} kB`
  return `${tenth.format(bytes / 1_000_000)} MB`
}

export function formatMs(ms: number): string {
  if (ms < 1_000) return `${tenth.format(ms)} ms`
  if (ms < 60_000) return `${tenth.format(ms / 1_000)} s`
  const all = Math.round(ms / 1_000)
  const [minutes, seconds] = [Math.floor(all / 60), all % 60]
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`
}

/** `14:02:07`. */
export const formatClock = (at: number): string => clock.format(at)

/** `14:02:07.123`, for what happens several times a second. */
export const formatFine = (at: number): string => fine.format(at)

/** `Dec 25 14:02:07`. */
export const formatStamp = (at: number): string =>
  `${day.format(at)} ${formatClock(at)}`

/** The time, with the day when it is not today. */
export const formatWhen = (at: number, now = Date.now()): string =>
  isToday(at, now) ? formatClock(at) : formatStamp(at)

/** In the middle of a sentence: `at 14:02:07`, or `on Dec 25 at 14:02:07`. */
export const whenSaid = (at: number, now = Date.now()): string =>
  `${isToday(at, now) ? "" : `on ${day.format(at)} `}at ${formatClock(at)}`

/** With the milliseconds, and with the day when it is not today. */
export const formatFull = (at: number, now = Date.now()): string =>
  isToday(at, now) ? formatFine(at) : `${day.format(at)} ${formatFine(at)}`

/** `3 min ago`. Less than a second is `now`. */
export function formatAgo(at: number, now = Date.now()): string {
  const s = Math.floor((now - at) / 1_000)
  if (s < 1) return "now"
  if (s < 60) return `${s} s ago`
  if (s < 3_600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3_600)} h ago`
  return `${formatMany(Math.floor(s / 86_400), "day", "days")} ago`
}

/** Refusals start in lower case, as the terminal shows them. The name of a room or a tab stays as it is. */
export const asSentence = (text: string): string =>
  text.replace(/^\p{Ll}+(?=[\s,])/u, (word) =>
    word.replace(/^./u, (letter) => letter.toUpperCase()),
  )

/** `ana` from `user:ana`: the prefix only says it is a person. The prefix of an agent stays. */
export const shortName = (actor: string): string =>
  actor.startsWith("user:") ? actor.slice("user:".length) : actor
