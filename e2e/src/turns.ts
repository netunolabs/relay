/** Does the work for each item, a few at a time. */
export async function inTurns<T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<unknown>,
) {
  const left = [...items]
  const next = async () => {
    while (left.length) await work(left.shift() as T)
  }
  await Promise.all(Array.from({ length: atOnce }, next))
}
