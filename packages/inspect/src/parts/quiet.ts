import type { FrameRow } from "../api/protocol.ts"

const QUIET = new Set(["ping", "pong", "mark", "ws:ping", "ws:pong"])

/** Whether the frame only keeps the connection open. */
export const isQuiet = ({ type }: Pick<FrameRow, "type">): boolean =>
  QUIET.has(type)

/** Whether it is a connection that dropped without a close. It sits among the frames, but nobody sent it. */
export const isLost = ({ type }: Pick<FrameRow, "type">): boolean =>
  type === "ws:lost"
