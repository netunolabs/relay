const HEX = /^#[0-9a-f]{6}$/i

// Dark enough for a white name on top.
const COLORS = [
  "#b3261e",
  "#0b6bcb",
  "#1e7a3c",
  "#8a4b00",
  "#7b3fb5",
  "#00696b",
  "#ad1457",
  "#3949ab",
  "#5d6b00",
  "#b33c00",
  "#455a64",
  "#8e24aa",
] as const

/**
 * Always the same color for the same person, on every screen. The chosen one wins if it is
 * `#rrggbb`.
 */
export function colorOf(person: string, chosen?: string): string {
  if (chosen && HEX.test(chosen)) return chosen
  let sum = 0
  for (const letter of person)
    sum = (Math.imul(sum, 31) + (letter.codePointAt(0) ?? 0)) >>> 0
  return COLORS[sum % COLORS.length] ?? COLORS[0]
}
