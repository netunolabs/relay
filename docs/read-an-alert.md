# Read an alert

**When:** an e-mail from Cloudflare arrived with the name of your Worker. If nobody has turned the alerts on yet:

```sh
npx @netunolabs/relay alerts --email team@acme.com
```

| Alert | What it says |
| --- | --- |
| `<worker>-errors` | There was an error in the last 5 minutes |
| `<worker>-delivery-late` | Who keeps the rooms has not received one of them for more than 5 minutes |

The command creates the two, or updates them. It needs `CLOUDFLARE_ACCOUNT_ID` in the environment, and a `CLOUDFLARE_API_TOKEN` with **Notifications Edit** and **Workers Observability Read**. It finds each alert by its name: if you rename one in the dashboard, the next run makes another next to it. A webhook that you add there stays.

## The commands

```sh
npx @netunolabs/relay stats 30        # what happened in the last 30 minutes, by event
npx @netunolabs/relay inspect --prod  # the logs, with the room of each one
```

They need the same account, and a token that reads: **Workers Observability Read**, **Account Analytics Read** and, for `inspect`, **Workers Scripts Read**.

| Event | What to do |
| --- | --- |
| `outbox-late` | Your server does not answer, or refuses. Nothing is lost: the room tries again until your server is back |
| `outbox-stopped` | **It does not go away on its own.** The room and your database have different histories, and the delivery of that block stopped. Fix the data, and call `relay.room(id).resume(block)` from [your server](../packages/server/README.md) |
| `misconfigured` | A variable is missing, and the rooms do not open. The `flaw` in `/healthz` says which one. If it started with a deploy, [go back](rollback.md) |
| `day-full` | One room wrote the most it can in a day, and refuses the rest until 00:00 UTC. It is almost always a loop in the app. If it is not, raise `maxDayBytes`: see [Limits](limits-and-errors.md#limits-you-can-change) |
| `load-failed` | A room asked for its content when it opened, and the answer did not come or could not be used. In `api` mode, look at the `state` route of your server |
| `doc-blocked` | A doc reached its limit (`full`), or its room wrote the most it can in a day (`day`). In both, people can only delete. For `full`, start a new doc or make this one smaller: see [The doc](limits-and-errors.md#the-doc) |
| `write-failed`, `alarm-failed`, `room-failed` | A room failed, and starts again from what it saved. Once is noise. Many times in the same room is a defect |
| Any other | Look at the `error` field of the line in `inspect --prod`. If it repeats, [open an issue](https://github.com/netunolabs/relay/issues) with it |

## How to know it worked

- `npx @netunolabs/relay stats 10` no longer shows the event.
- `npx @netunolabs/relay smoke` passes.

**Silence is not proof.** If the Worker does not run, the alerts count zero. After a deploy, `npx @netunolabs/relay stats --wait <version>` waits up to 5 minutes for the log of that version, with the name that `deploy` printed. If Cloudflare refuses the token, it stops at once and names the permission that is missing.
