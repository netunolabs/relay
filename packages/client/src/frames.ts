import type {
  AnsweringFrame,
  ConversationFrame,
  DocFrame,
  EndFrame,
  HeardFrame,
  InitFrame,
  MessageFrame,
  PeopleFrame,
  PostedFrame,
  RefusedFrame,
  ShutFrame,
  SumFrame,
  TurnFrame,
  WaitingFrame,
} from "@netunolabs/relay-contract"

export type ConversationOnlyFrame =
  | ConversationFrame
  | MessageFrame
  | AnsweringFrame
  | TurnFrame
  | EndFrame
  | WaitingFrame
  | PostedFrame

/** What belongs to a single block. */
export type BlockFrame =
  | ConversationOnlyFrame
  | DocFrame
  | SumFrame
  | RefusedFrame

/** Everything the room sends in JSON. */
export type Frame =
  | InitFrame
  | PeopleFrame
  | HeardFrame
  | ShutFrame
  | BlockFrame
