import { useRef, useSyncExternalStore } from "react"
import type { Store } from "../store.ts"

const isList = (v: unknown): v is readonly unknown[] => Array.isArray(v)

const isPlain = (v: unknown): v is Record<string, unknown> =>
  Object.prototype.toString.call(v) === "[object Object]"

function isAlike(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (isList(a) && isList(b))
    return a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  if (!isPlain(a) || !isPlain(b)) return false
  const [one, other] = [Object.keys(a), Object.keys(b)]
  if (one.length !== other.length) return false
  return one.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]))
}

/** Takes the part that matters. `before` is the last one this returned. */
type Select<S, T> = (state: S, before?: T) => T

/**
 * A part of a state. It only re-renders if the part changed: a new list or object with the same
 * items is the same part.
 */
export function useStore<S, T>(store: Store<S>, pick: Select<S, T>): T {
  const last = useRef<{ from: S; pick: Select<S, T>; part: T } | null>(null)
  const get = () => {
    const from = store.get()
    const known = last.current
    if (known && known.from === from && known.pick === pick) return known.part
    const next = pick(from, known?.part)
    const part = known && isAlike(known.part, next) ? known.part : next
    last.current = { from, pick, part }
    return part
  }
  return useSyncExternalStore(store.subscribe, get, get)
}
