# Netuno Relay with React

One page with most of what a room does: who is here and where their pointers are, a doc that people edit together, and a conversation with an agent. It needs no account, no database and no server.

```sh
git clone --depth 1 https://github.com/netunolabs/relay.git
cp -r relay/examples/react my-room
cd my-room
npm install
npm run dev
```

Open the URL that Vite prints in two new tabs: each one enters as a person. A duplicated tab is still the same person.

`npm run dev` runs `relay start --exec vite`: the relay and Vite together, with an example agent that repeats what it hears. The rooms are kept in `.relay/`. For another port, run `npm run dev -- --port 8791` and change the URL of `devTicket` in `src/app.tsx`.

## What to read

| File | What it shows |
| --- | --- |
| [`src/app.tsx`](src/app.tsx) | **Start here:** who is in this tab, the room, the connection and who else is here |
| [`src/cursors.tsx`](src/cursors.tsx) | Presence: what each tab shares, and what it reads from the others |
| [`src/shared-text.tsx`](src/shared-text.tsx) | The doc, in a Tiptap editor, and the text that could not enter it |
| [`src/chat.tsx`](src/chat.tsx) | The conversation: the answer that arrives bit by bit, the queue of the agent and what was not sent |

The rest is looks: `src/people.tsx` has the name and the avatar of each person, and `src/style.css` is all the CSS.

**See each state.** Stop `npm run dev` with the tabs open, write something, and start it again: nothing is lost. With `npx @netunolabs/relay start --mode none --exec vite`, only the presence is left. With `npx @netunolabs/relay start --agent off --exec vite`, nobody answers.

## With your server

`devTicket` gives a ticket to whoever asks, and only works on your computer. In your app, your server decides who enters. The [first page of the project](https://github.com/netunolabs/relay/blob/main/README.md#add-your-server) has that server, a `server.mjs` on port 3000. Copy it to this folder, and:

1. In `src/app.tsx`, change `devTicket` for `ticketFrom`, with the person who is signed in:

   <!-- check page -->
   ```ts
   import { ticketFrom } from "@netunolabs/relay-client"

   const ticket = ticketFrom("/api/relay/ticket", "user:ana")
   ```

2. Send what the page asks at `/api` to your server:

   ```ts
   // vite.config.ts
   import react from "@vitejs/plugin-react"
   import { defineConfig } from "vite"

   export default defineConfig({
     plugins: [react()],
     server: { proxy: { "/api": "http://127.0.0.1:3000" } },
   })
   ```

3. Start the relay with your server, and Vite in another terminal:

   ```sh
   npm install @netunolabs/relay-server
   npx @netunolabs/relay start --exec "node server.mjs"
   npx vite
   ```
