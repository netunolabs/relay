import {
  conversationIn,
  devTicket,
  postIn,
  RelayClient,
} from "@netunolabs/relay-client"

const [, , url = ""] = process.argv

async function until(isSo: () => unknown, what: string) {
  for (const end = Date.now() + 20_000; !isSo(); ) {
    if (Date.now() > end) throw new Error(`did not arrive in time: ${what}`)
    await new Promise((done) => setTimeout(done, 20))
  }
}

function open(user: string) {
  const ticket = devTicket(url, { user })
  const client = new RelayClient({ person: ticket.person, ticket })
  const room = client.room("room")
  room.subscribe(() => {})
  return { client, room: room.it }
}

const ana = open("ana")
const bia = open("bia")
const sees = () => ana.room.get().people.some(({ name }) => name === "bia")
await until(sees, "bia in the room")

const chat = conversationIn(bia.room, "chat")
chat.subscribe(() => {})
postIn(ana.room, "chat", { text: "hi", to: ["agent:echo"] })
await until(
  () => chat.it.get().messages.length === 2,
  "the answer of the agent",
)

for (const { client } of [ana, bia]) client.close()
