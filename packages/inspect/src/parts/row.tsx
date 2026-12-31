import { useIsCloud } from "../state/react.ts"
import { formatCount, formatFine, formatStamp } from "./format.ts"

/** The number of a row. In the cloud it is a time in disguise, and says nothing to anyone. */
export function RowNumber({ n }: { n: number }) {
  return useIsCloud() ? null : `#${formatCount(n)}`
}

/** The time of a row. Rows of the cloud span a whole day, so they carry the day. */
export function RowTime({ at }: { at: number }) {
  return (
    <span className="font-mono text-[11px] text-faint-foreground">
      {useIsCloud() ? formatStamp(at) : formatFine(at)}
    </span>
  )
}
