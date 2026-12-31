# @netunolabs/relay

Netuno Relay in your terminal: realtime rooms on your computer, with no account and no database, and then on your own Cloudflare account. The compiled Worker is the same in both.

```sh
npm install -D @netunolabs/relay
npx @netunolabs/relay start
```

It needs Node 22.19 or newer. Your page connects to `http://127.0.0.1:8790` with [`@netunolabs/relay-client`](https://github.com/netunolabs/relay/blob/main/packages/client/README.md), and an example agent answers to any `agent:<name>`. The [first page of the project](https://github.com/netunolabs/relay) says what a room is and has an app to copy.

**Always write the whole name, `npx @netunolabs/relay`.** Without the scope, `relay` on npm is another package. In a `package.json` script, with this package installed, `relay` is enough.

| On your computer | |
| --- | --- |
| [`relay start`](#start) | Runs the relay until Ctrl+C |
| [`relay inspect`](#inspect) | Opens a screen with everything that happens in it |
| [`relay chaos <action>`](#chaos) | Provokes a fault of the cloud |
| [`relay ticket <room>`](#ticket-and-env) | Prints a ticket |
| [`relay env`](#ticket-and-env) | Prints the keys that your app's server uses |

| [On your Cloudflare account](#on-your-cloudflare-account) | |
| --- | --- |
| [`relay keys`](#keys) | Creates the keys, and guides you through a key swap |
| [`relay deploy`](#deploy) | Deploys the relay, and checks it |
| [`relay smoke`](#smoke) | Walks through a test room on the live relay |
| [`relay stats`](#stats) | Shows its metrics and its logs |
| [`relay alerts`](#alerts) | Creates two e-mail alerts |

`npx @netunolabs/relay <command> --help` lists the options. A command exits with 0, with 1 if something failed, or with 2 if it was called the wrong way.

## start

```sh
npx @netunolabs/relay start --exec vite
```

| Option | |
| --- | --- |
| `--port <number>` | The port. Default: 8790 |
| `--exec <command>` | Runs your app with the keys in its environment. The relay stops when it stops |
| `--mode <none\|embedded\|api>` | [Who keeps the rooms](https://github.com/netunolabs/relay/blob/main/README.md#who-keeps-the-rooms). Default: `embedded`, which is this folder |
| `--agent <url\|off>` | In `embedded`, who answers for the agents: where the handler of your server is. Default: the example agent |
| `--api <url>` | Turns on the `api` mode: where the handler of your server is |
| `--fast` | Delivers the doc in 0.2 s and the conversations in 0.1 s, for tests |
| `--ephemeral` | Keeps everything in a temporary folder that is deleted on exit, the keys too: only the app of `--exec` gets them |
| `--reset` | Deletes the rooms first, and keeps the keys |
| `--verbose` | Shows the whole log, with the metrics |

With a server of yours, `--exec` runs it with `RELAY_URL`, `RELAY_TICKET_KEY`, `RELAY_INTERNAL_SECRET` and `RELAY_CALLBACK_SECRET`:

```sh
npx @netunolabs/relay start --agent http://127.0.0.1:3000/internal/relay --exec "node server.mjs"
npx @netunolabs/relay start --api http://127.0.0.1:3000/internal/relay --exec "node server.mjs"
```

The README of [`@netunolabs/relay-server`](https://github.com/netunolabs/relay/blob/main/packages/server/README.md) has a server for each one.

## inspect

```sh
npx @netunolabs/relay inspect
```

It opens the screen of the `relay start` of this folder, which is also at `http://127.0.0.1:8790/_inspect`. It works offline, and has:

- **Each room:** the people in it with their tickets, the doc, the conversations, what is not delivered yet, and its SQLite, read-only.
- **The whole relay:** every WebSocket frame, every call to your server with what went and what came back, the logs and the metrics.
- **The [faults](#the-faults),** each one a button.

Looking does not wake a room. Only the room itself knows its presence and its content, so the screen asks before it wakes one. The frames and the calls stay in the memory of `start`, up to a limit, and end with it.

| Option | |
| --- | --- |
| `--no-open` | Only prints the URL, without opening the browser |
| `--prod` | The live relay of this folder, read-only: the last 24 hours, with no content and no buttons |
| `--content` | With `--prod`, also shows the doc and the conversations. It wakes the room, and needs `RELAY_INTERNAL_SECRET` in the environment |
| `--port <number>` | With `--prod`, the port of the screen. Default: 8792 |

`--prod` reads the `name` and the `url` in the `netuno-relay.json` of the folder. It needs [an account and an API token](#sign-in) in the environment.

## chaos

What breaks in the cloud breaks here with one command, or one button of the screen:

```sh
npx @netunolabs/relay chaos cut my-room --person ana --for 10s
npx @netunolabs/relay chaos api --route turn --status 503 --for 10s
npx @netunolabs/relay chaos list
npx @netunolabs/relay chaos clear
```

### The faults

| `relay chaos` | On the screen | What it does | What it does not imitate |
| --- | --- | --- | --- |
| `hibernate <room>` | Hibernate | Unloads the room from memory, with its connections open | The wait of about 10 s |
| `latency [room]` | Latency | Delays what goes through a tab, with jitter | A narrow band, and a slow ticket |
| `api` | API | A call to your server fails, takes long, or is lost after your server saved it | A server that knows about the failure: with `--status`, the call does not reach it |
| `alarm <room>` | Alarm | The next alarm of the room does not fire, fires late, or fires now | A room that notices nothing: it hibernates twice around it |
| `deploy` | Regular deploy | Hibernates every room, and drops nobody | New code, and each room at its own time |
| `cut [room]` | Cut | Drops the TCP of a tab, without a close | A network that disappears without a sign: for that, `freeze` |
| `freeze [room]` | Freeze | Nothing gets through a tab, and the connection stays open | A frozen app: the tab notices the silence and opens another connection |
| `crash <room>` | Crash the room | The room crashes in the middle of its work | Starting again on another machine |
| `cool <room>` | Cool down | Deletes the room's copy, and loads it again from whoever keeps it | An empty room: here, the people in it drop and come back |
| `deploy --immediate` | Immediate deploy | Restarts the whole relay | New code, and each room at its own time |
| `list`, `clear [fault]` | | Lists the faults that are on. Clears one, like `f1`, or all of them | |

Nothing here imitates the 128 MB of memory of a room, nor the CPU limit.

| Option | |
| --- | --- |
| `--for <time>` | How long, like `500ms`, `10s` or `2m`. Nobody comes back from a cut before that. A fault that happens at once repeats every second |
| `--person <id>` | Only the connections of this person, like `ana` |
| `--line <connection>` | Only this connection, like `c1` |
| `--delay <time>`, `--jitter <time>` | How much to delay the frames, the alarm or the call, and how much it varies |
| `--lose` | The alarm does not fire, or the answer of your server is lost on the way |
| `--hurry` | The alarm fires now |
| `--route <route>` | Which call: `state`, `sync`, `snapshot` or `turn`. Default: all. In `embedded`, only `turn` goes out |
| `--status <number>` | What your server answers, from 400 to 599 |
| `--times <number>` | How many calls fail |
| `--immediate` | With `deploy`, drops everyone |
| `--url <url>` | The `relay start` to act on. Default: the one of this folder |

## ticket and env

```sh
npx @netunolabs/relay ticket my-room --user ana --name Ana --level read
npx @netunolabs/relay env >> ../my-server/.env.local
```

`ticket` prints a ticket for a room of the `relay start` of this folder, to try a connection by hand. It is valid for one minute and one connection. Default: the person `dev`, with the level `write`.

`env` prints the four variables above, for a server that runs apart from `--exec`. Run it in the folder of `start`. The keys stay the same after a `--reset`.

## On your Cloudflare account

Write a `netuno-relay.json`, with a name and the origin of your app:

```json
{ "name": "acme-relay", "origins": ["https://app.acme.com"] }
```

```sh
npx @netunolabs/relay keys
npx @netunolabs/relay deploy
npx @netunolabs/relay keys show
```

The last one prints what goes in the environment of your app's server, with the URL.

[Deploy](https://github.com/netunolabs/relay/blob/main/docs/deploy.md) tells it step by step. After that, there is [a short guide for each task](https://github.com/netunolabs/relay/blob/main/docs/README.md#with-a-relay-that-is-live): update, undo a deploy, swap a key, and the rest.

### Sign in

| Command | What it needs |
| --- | --- |
| `deploy` | The sign-in of wrangler, `npx wrangler login`, or a `CLOUDFLARE_API_TOKEN` in the environment |
| `stats`, `inspect --prod` | `CLOUDFLARE_ACCOUNT_ID`, and a `CLOUDFLARE_API_TOKEN` with Account Analytics Read and Workers Observability Read. `inspect` also needs Workers Scripts Read |
| `alerts` | `CLOUDFLARE_ACCOUNT_ID`, and a `CLOUDFLARE_API_TOKEN` with Notifications Edit and Workers Observability Read |
| `smoke` | No account: the keys of this folder or, in CI, `SMOKE_KEY` and `INTERNAL_SECRET` |

### keys

`relay keys` creates the keys the first time, and says what to do next every other time. They are in `.relay/cloud.json`, outside git.

**Keep a copy of `.relay/cloud.json` in a password manager.** The private keys exist only there. To restore it, put it back in the same place.

| Command | |
| --- | --- |
| `relay keys show` | Prints what goes in your app's server |
| `relay keys show --ci` | Prints what your CI needs to deploy |
| `relay keys add` | Creates a second key, to [start a swap](https://github.com/netunolabs/relay/blob/main/docs/rotate-key.md) |
| `relay keys drop <kid>` | Takes the old key out. With `--force`, it does so even with people inside, for a key that leaked |
| `relay keys drop smoke` | Puts another key in the place of the one that signs the smoke test, for [when it leaked](https://github.com/netunolabs/relay/blob/main/docs/rotate-key.md#the-key-of-the-smoke-test-leaked) |

### deploy

It sends the code and the secrets in one version, waits until that version answers, walks through a test room and prints the URL.

| Option | |
| --- | --- |
| `--dry-run` | Shows the config and what would change, and deploys nothing |
| `--tag <version>` | The name of this version in the logs. Default: one that never repeats |
| `--no-smoke` | Does not walk through the test room |
| `--immediate` | Restarts every room now, and does not check the keys first. The people inside reconnect |

**It checks the keys first.** It asks the live relay which keys it accepts, and stops if the deploy would take away one that someone may be using. The message says what to do.

**It runs wrangler,** the one installed in your project. On your computer, `npx` downloads one if there is none. In a CI, it stops and says which version to install.

**In your CI,** the keys come from the environment, the folder is not read, and there is no check of the keys: after each step of a key swap, update the secrets of the CI before the next deploy. See [From your CI](https://github.com/netunolabs/relay/blob/main/docs/deploy.md#from-your-ci).

### smoke

`npx @netunolabs/relay smoke` enters a test room of the live relay, writes in it and deletes it. `deploy` already does it at the end. It takes the URL as an argument, `relay smoke https://relay.acme.com`, or from the `netuno-relay.json`. `--tag <version>` waits for this version to be live first. A new URL on `workers.dev` takes up to 2 minutes to exist.

### stats

`npx @netunolabs/relay stats 30` shows the metrics and the logs of the last 30 minutes. Default: 60. `--wait <version>` only waits, up to 5 minutes, for the metric and the log of a deploy.

### alerts

`npx @netunolabs/relay alerts --email you@acme.com` creates two [e-mail alerts](https://github.com/netunolabs/relay/blob/main/docs/read-an-alert.md), or updates them: errors in the last 5 minutes, and deliveries that are late. It leaves alone the alerts that it did not create. Without `--email`, it takes `ALERT_EMAIL` from the environment, or keeps whoever gets them already.

## The `netuno-relay.json`

Only `name` is required. A wrong name or a wrong value stops the command, with everything there is to fix.

```json
{
  "name": "acme-relay",
  "url": "https://relay.acme.com",
  "customDomain": true,
  "origins": ["https://app.acme.com"],
  "agentUrl": "https://api.acme.com/internal/relay",
  "archiveDays": 365,
  "admissions": { "namespaceId": "1001", "limit": 30, "period": 10 },
  "metrics": "acme_relay",
  "limits": { "docSyncMs": 5000 }
}
```

| Field | What it changes | Without it |
| --- | --- | --- |
| `name` | The name of the Worker in your account: up to 63 lowercase letters, numbers and hyphens | The command does not run |
| `origins` | The pages that people enter from, like `https://app.acme.com`, with no slash at the end | No browser enters |
| `url` | The URL of the relay. With [your own domain](https://github.com/netunolabs/relay/blob/main/docs/custom-domain.md), the `workers.dev` one closes | The one Cloudflare gives on `workers.dev`, which `deploy` prints |
| `customDomain` | `true`: `deploy` connects the domain of the `url`, which must be of a zone in the same account | You connect it, on the dashboard or in Terraform |
| `upstream` | [Who keeps the rooms](https://github.com/netunolabs/relay/blob/main/README.md#who-keeps-the-rooms): `none`, `embedded` or `api` | `embedded` |
| `callbackUrl` | In `api`, where the handler of your server is: the final URL, because the relay does not follow redirects. `null`: it does not exist yet, and only the `test:` rooms open | In `api`, the command does not run |
| `agentUrl` | In `embedded`, who answers for the agents: where the handler with your `turn` is, without a redirect either | Nobody answers |
| `archiveDays` | In `embedded`, how many days a room lasts after the last write in it | Nothing expires |
| `kickIndex` | Whether you can kick someone without saying from which rooms | `true`, and `false` in `api` |
| `testRooms` | `false` closes the `test:` rooms. `smoke` then only says that it did not walk through them | `true` |
| `admissions` | How many times a person can try to enter a room: 30 in 10 seconds, in the example above, which are also the defaults. `namespaceId` is a number, between quotes, that no other Worker of the account uses. `period` is 10 or 60 | Only `maxConnections` holds them |
| `metrics` | The name of the dataset of the metrics. Turn on [Analytics Engine](https://dash.cloudflare.com/?to=/:account/workers/analytics-engine) in the account first | Only the logs. `inspect --prod` has no rooms and no calls |
| `locationHint` | Where the rooms start, as a hint: `wnam`, `enam`, `sam`, `weur`, `eeur`, `apac`, `apac-ne`, `apac-se`, `oc`, `afr` or `me`. [What each one is](https://developers.cloudflare.com/durable-objects/reference/data-location/) | Close to whoever opens each one first |
| `jurisdiction` | Where the rooms run and are kept, guaranteed: `eu`, `us` or `fedramp`. To change it later is to start another relay, with the rooms empty | No guarantee |
| `limits` | The [limits](#limits) of each room: only the ones you change | The ones in the list |

### Limits

`limits` takes only the ones that you change, by name, like the `docSyncMs` above. [The list](https://github.com/netunolabs/relay/blob/main/docs/limits-and-errors.md#limits-you-can-change) has the 15 names, what each one does, and its default. The same page has the limits that do not change.

## The folder

`.relay/` has the rooms and the keys of this computer and, in `cloud.json`, the keys of the live relay. It keeps itself out of git.

A `netuno-relay.json` in the folder also applies to `start`: the mode, the limits and how long the rooms last. The URL and the keys are always the ones of this computer, and an option of the command wins over the file. The `callbackUrl` and the `agentUrl` are for the live relay: here, use `--api` and `--agent`.

## In your code

| Import | What is in it |
| --- | --- |
| `@netunolabs/relay/config` | Reads and checks a `netuno-relay.json`: `parseConfig(text)` returns it or throws a `ConfigError`, with every problem in `problems`. Also `DEFAULT_LIMITS` |
| `@netunolabs/relay/worker` | The compiled Worker: `WORKER` is its folder, `workerCode()` its code, and `wranglerFor(config)` the wrangler config of a relay |
| `@netunolabs/relay/wrangler` | `wranglerOf` and `secretsOf(config)`, which says the secrets that a deploy needs |

Windows and Alpine Linux are not tested.

## License

[MIT](https://github.com/netunolabs/relay/blob/main/LICENSE). The code of others inside this package is listed in its `THIRD_PARTY_NOTICES.md`.
