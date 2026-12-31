import {
  conversationIn,
  postIn,
  RelayClient,
  ticketFrom,
} from "@netunolabs/relay-client"

// A tab without a screen: enters with a ticket from this route, says something and waits for the save.
const [route] = process.argv.slice(2)
const person = "user:ana"
const client = new RelayClient({ person, ticket: ticketFrom(route, person) })
const room = client.room("my-room")
room.subscribe(() => {})
const chat = conversationIn(room.it, "general")
chat.subscribe(() => {})

async function until(read, what) {
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    if (read()) return
    await new Promise((done) => setTimeout(done, 50))
  }
  const { status } = room.it.get()
  throw new Error(`did not arrive in time: ${what}. ${JSON.stringify(status)}`)
}

const text = `Hi, from ${new Date().toISOString()}`
await until(() => room.it.get().status.phase === "live", "entering the room")
postIn(room.it, "general", { text })
const isSaid = () => {
  const { messages, outgoing } = chat.it.get()
  return (
    !outgoing.length && messages.some(({ parts }) => parts[0].text === text)
  )
}
await until(isSaid, "the message saved in the room")
client.close()
