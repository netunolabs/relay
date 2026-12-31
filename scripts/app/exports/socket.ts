import {
  RelaySocket,
  type SocketOptions,
} from "@netunolabs/relay-client/socket"

declare const options: SocketOptions
export const { onLevel, onStatus } = options
export const socket = new RelaySocket(options)
