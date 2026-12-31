import { RelayClient } from "@netunolabs/relay-client"
import { useDoc, useDocField } from "@netunolabs/relay-client/react/doc"

// What an app exports: with `declaration`, each type here needs a public name.
const client = new RelayClient({
  person: "user:ana",
  ticket: async () => {
    throw new Error("only the types matter here")
  },
})
export const room = client.room("room")
export const useText = () => useDoc()
export const useTitle = () => useDocField("title")
