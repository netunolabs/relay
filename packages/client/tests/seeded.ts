let state = 1

/** Tommy Ettinger's mulberry32, in JavaScript: the same number always gives the same story. */
export const draw = () => {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}

export const reseed = (seed: number) => {
  state = seed
}

export const chance = (p: number) => draw() < p

export const pick = <T>(list: readonly T[]): T => {
  const one = list[Math.floor(draw() * list.length)]
  if (one === undefined) throw new Error("empty list")
  return one
}

// The clientIDs also come from the random pick. lib0 keeps the function when it loads: this file
// loads first, in a `vi.hoisted`.
Object.defineProperty(crypto, "getRandomValues", {
  value<T extends ArrayBufferView>(array: T): T {
    const { buffer, byteOffset, byteLength } = array
    const bytes = new Uint8Array(buffer, byteOffset, byteLength)
    for (let i = 0; i < bytes.length; i++) bytes[i] = draw() * 256
    return array
  },
})
