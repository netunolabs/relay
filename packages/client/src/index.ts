export type {
  CloseCode,
  Connection,
  Level,
  Message,
  OpenRefusal,
  Part,
  Turn,
  Waiting,
} from "@netunolabs/relay-contract"
export type { AppEvent, AppPresence } from "./app-types.ts"
export { RelayClient } from "./client.ts"
export { colorOf } from "./color.ts"
export {
  type Conversation,
  type ConversationView,
  conversationIn,
  type NewMessage,
  postIn,
} from "./conversation.ts"
export {
  type DevTicket,
  type DevTicketOptions,
  devTicket,
} from "./dev-ticket.ts"
export type {
  RelayClientOptions,
  RoomOptions,
  TicketSource,
} from "./options.ts"
export type { OutgoingPost, PostState } from "./outbox.ts"
export type {
  EventInfo,
  Me,
  Person,
  PresenceState,
  SharedValue,
} from "./presence.ts"
export type { Room, RoomView } from "./room.ts"
export { type Ticket, TicketError, ticketError } from "./socket.ts"
export type {
  ClosedReason,
  ReadonlyReason,
  RelayIssue,
  RoomStatus,
  SaveStatus,
} from "./status.ts"
export type { Handle } from "./store.ts"
export { ticketFrom } from "./ticket-from.ts"

/**
 * Your app's types, once for everything here: `declare module "@netunolabs/relay-client" {
 * interface Register { presence: { … }; event: … } }`
 */
// In this file, not where it is used: an app can only add fields to what the entry itself declares.
// biome-ignore lint/suspicious/noEmptyInterface: a `type` does not accept the app's fields
export interface Register {}
