import { isMode, MODES, type Mode } from "@netunolabs/relay/config"

/** The mode written in `MODE`. Default: `api`. */
export function modeNow(asked = process.env.MODE): Mode {
  const mode = asked || "api"
  if (!isMode(mode))
    throw new Error(`MODE is one of ${MODES.join(", ")}, not "${mode}"`)
  return mode
}

/** Only the mode written in `MODE`. Default: all three. */
export const modesNow = (asked = process.env.MODE): readonly Mode[] =>
  asked ? [modeNow(asked)] : MODES
