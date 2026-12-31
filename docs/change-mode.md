# Change the mode

**When:** [who keeps the rooms](../README.md#who-keeps-the-rooms) has to change. The usual case is from `embedded` to `api`, to have the content in your own database.

**Do not count on the old content to move.** The old copy stays where it was. Going to `api`, this is what happens to a room that has content, if your database does not know it:

| The room, when you deploy | What happens |
| --- | --- |
| It is [cold](concepts.md#when-a-room-sleeps) | It starts empty |
| It is not cold, and it still has every entry of the conversation, or of the doc | On the next message or edit, it delivers all of them to your server, from entry 1 |
| It is not cold, and the first entries are no longer in it | Your server answers `gap`, and the log says [`outbox-stopped`](read-an-alert.md#the-commands). Nothing new of that conversation, or of that doc, reaches your database. `resume` stops again at the same place |

The last one is common: a conversation that was cold once came back with only its last 50 messages. So do one of these before the deploy:

- **Import** each conversation and each doc, with the numbers that they have now. Step 1 below says how.
- **Start with new room names**, and leave the old rooms behind.
- **Delete the old rooms**, with `relay.room(id).delete({ at })`.

## From `embedded` to `api`

1. **Copy what matters**, with the relay still in the old mode. With [`@netunolabs/relay-server`](../packages/server/README.md), `relay.room(id).getDoc()` reads the doc, and `relay.room(id).conversation(name).getMessages()` reads a conversation, up to 200 messages at a time. Save them in your database, in the form that your [`state`](your-server.md#state-what-you-have-of-a-block) route answers:

   - **A message** keeps its `seq`, its `at` and its `actor`. With another `at` or `actor` under the same number, the delivery stops.
   - **A doc** is a snapshot: the `data` and the `editor` of `getDoc()`, with its `seq` in `upto` and in `last`.

   Copy a room when nobody is writing in it: what comes after the copy is not in it.
2. **Change `netuno-relay.json`.** Nothing changes on the live relay until you deploy. Remove `agentUrl` and `archiveDays`, if you have them: they only exist in `embedded` mode.

   ```json
   {
     "name": "acme-relay",
     "origins": ["https://app.acme.com"],
     "upstream": "api",
     "callbackUrl": "https://api.acme.com/internal/relay"
   }
   ```

3. **Get `RELAY_CALLBACK_SECRET`.** It is only printed after step 2:

   ```sh
   npx @netunolabs/relay keys show
   ```

4. **Put the four routes of [your server](your-server.md#3-what-the-relay-asks-you-for) live, with that secret.** While they do not answer, a cold room does not open. Check them with [`check.mjs`](../packages/server/README.md#check-your-api), with your `callbackUrl` as its `url`, and the secret of step 3. The one from `relay env` is for your computer.

   ```sh
   RELAY_CALLBACK_SECRET='<the secret>' node check.mjs
   ```

   It writes rooms named `check:…` in your database. Delete them after.
5. **Deploy:**

   ```sh
   npx @netunolabs/relay deploy --dry-run
   npx @netunolabs/relay deploy
   ```

**If your CI deploys**, merge the change of the file only after step 4. Before that, add `CALLBACK_SECRET` to the secrets of the CI: `npx @netunolabs/relay keys show --ci` prints it.

**Kicks change too.** In `api` mode, your server is the one that knows which rooms each person can be in. In `createTicketHandler`, change `kicks: "everywhere"` to `"rooms"`, with `note` and `now`. Or put `"kickIndex": true` in the file, and the relay goes on finding them.

## How to know it worked

- `deploy --dry-run` warns that the mode changes.
- `curl https://relay.acme.com/healthz` shows `"mode":"api"` and `"flaw":null`.
- A message in a new room shows up in your database.

**To go back**, put the old file back: `upstream`, `agentUrl` and `archiveDays` as they were, and no `callbackUrl`. Put `kicks` back on your server too, and deploy. What people wrote in between stays in the mode where they wrote it.
