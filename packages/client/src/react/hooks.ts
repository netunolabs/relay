import { useCallback, useEffect, useEffectEvent, useState } from "react"
import type {
  AppEvent,
  AppEventInfo,
  AppMe,
  AppPerson,
  AppPresence,
} from "../app-types.ts"
import {
  type Conversation,
  type ConversationView,
  conversationIn,
  type NewMessage,
  postIn,
} from "../conversation.ts"
import { type SharedValue, valuesAt } from "../presence.ts"
import type { RoomView } from "../room.ts"
import type { RelayIssue, RoomStatus, SaveStatus } from "../status.ts"
import { useRoom, useRoomValue } from "./context.ts"
import { useStore } from "./use-store.ts"

const useRoomView = <T>(pick: (view: RoomView, before?: T) => T): T =>
  useStore(useRoomValue().handle, pick)

/**
 * Who this tab is in the room, and what it shares. `name` and `level` are null outside the room.
 * Takes a selector.
 */
export function useMe(): AppMe
export function useMe<T>(select: (me: AppMe) => T): T
export function useMe<T>(select?: (me: AppMe) => T) {
  return useRoomView<AppMe | T>(({ me }) => (select ? select(me) : me))
}

/** Everyone in the room, one entry per person or agent, this one too. Takes a selector. */
export function usePeople(): readonly AppPerson[]
export function usePeople<T>(select: (people: readonly AppPerson[]) => T): T
export function usePeople<T>(select?: (people: readonly AppPerson[]) => T) {
  return useRoomView<readonly AppPerson[] | T>(({ people }) =>
    select ? select(people) : people,
  )
}

/**
 * What other connections share under a key, without the empty ones. A change under another key does
 * not re-render the component.
 */
export const usePresence = <K extends string & keyof AppPresence>(
  key: K,
): readonly SharedValue<AppPresence[K]>[] =>
  useRoomView((view, before) => valuesAt(view, key, before))

/** The connection to the room. Takes a selector: `useRoomStatus(({ phase }) => phase)`. */
export function useRoomStatus(): RoomStatus
export function useRoomStatus<T>(select: (status: RoomStatus) => T): T
export function useRoomStatus<T>(select?: (status: RoomStatus) => T) {
  return useRoomView<RoomStatus | T>(({ status }) =>
    select ? select(status) : status,
  )
}

const saveOf = ({ save }: RoomView) => save

/** Whether this person's work is safe, over the doc, the unmerged text and the messages. */
export const useSaveStatus = (): SaveStatus => useRoomView(saveOf)

/**
 * Runs on each event. `onEnter` runs on each entry, the first one too: nobody tells you what
 * happened before it, so read your data again there.
 */
export function useRoomEvent(
  onEvent: (event: AppEvent, info: AppEventInfo) => void,
  { onEnter }: { onEnter?: () => void } = {},
) {
  const room = useRoom()
  const heard = useEffectEvent(onEvent)
  const entered = useEffectEvent(() => onEnter?.())
  useEffect(() => room.onEvent.add((e, info) => heard(e, info)), [room])
  useEffect(() => room.onEnter.add(() => entered()), [room])
}

/**
 * What went wrong and is worth telling on the screen: each code always asks for the same action.
 */
export function useRoomIssue(onIssue: (issue: RelayIssue) => void) {
  const room = useRoom()
  const failed = useEffectEvent(onIssue)
  useEffect(() => room.onIssue.add((issue) => failed(issue)), [room])
}

/** A conversation open on the screen: what is in it, and what can be done. */
export interface OpenConversation
  extends ConversationView,
    Pick<
      Conversation,
      "retry" | "discard" | "stop" | "askAgain" | "addOlder" | "setTyping"
    > {
  /**
   * Sends a message and returns its id, which shows in `outgoing` until the room saves it. `null`
   * if it is invalid: no parts, or too many agents.
   */
  post(message: NewMessage): string | null
}

/**
 * A conversation, open while a component uses it. Its functions never change: with `(c) => c.post`,
 * a new message does not re-render the component.
 */
export function useConversation(name: string): OpenConversation
export function useConversation<T>(
  name: string,
  select: (conversation: OpenConversation) => T,
): T
export function useConversation<T>(
  name: string,
  select?: (conversation: OpenConversation) => T,
) {
  const room = useRoom()
  const handle = conversationIn(room, name)
  const post = useCallback(
    (message: NewMessage) => postIn(room, name, message),
    [room, name],
  )
  return useStore<ConversationView, OpenConversation | T>(handle, (view) => {
    const { retry, discard, stop, askAgain, addOlder, setTyping } = handle.it
    const acts = { post, retry, discard, stop, askAgain, addOlder, setTyping }
    const open = { ...view, ...acts }
    return select ? select(open) : open
  })
}

const USES = ["pointermove", "pointerdown", "keydown", "wheel", "focus"]

/** True after a while with the tab hidden or unused. Share it in presence. */
export function useAway(ms = 60_000): boolean {
  const [isAway, setAway] = useState(false)
  useEffect(() => {
    let timer = setTimeout(() => setAway(true), ms)
    const used = () => {
      if (document.visibilityState === "hidden") return
      clearTimeout(timer)
      timer = setTimeout(() => setAway(true), ms)
      setAway(false)
    }
    const how = { passive: true, capture: true }
    for (const use of USES) addEventListener(use, used, how)
    document.addEventListener("visibilitychange", used)
    return () => {
      clearTimeout(timer)
      for (const use of USES) removeEventListener(use, used, how)
      document.removeEventListener("visibilitychange", used)
    }
  }, [ms])
  return isAway
}
