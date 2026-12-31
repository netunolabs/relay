# Netuno Relay on your Cloudflare account

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/netunolabs/relay/tree/main/templates/cloudflare)

Realtime rooms for your app: who is here, a doc that people edit together, and conversations with agents. The button copies this folder to your GitHub and deploys the relay to your account. The relay keeps everything that people write, with no other database and no other server.

## Before you click

On your computer, in a folder of your own:

```sh
npx @netunolabs/relay keys
```

It creates the keys in `.relay/cloud.json` and prints them. **Keep a copy of that file in a password manager:** the private half exists only there.

## What to paste in each field

| Field | What to paste |
| --- | --- |
| `TICKET_PUBLIC_KEYS` | The value that the command printed, from `{` to `}` |
| `INTERNAL_SECRET` | The value that the command printed |
| `ALLOWED_ORIGINS` | The origin of your app, with no slash at the end, like `https://app.acme.com`. For more than one, separate them with commas |

## After the deploy

1. **Check it.** Open `https://<name>.<your subdomain>.workers.dev/healthz`: `flaw` must be `null`. If it is not, it names what stops people from entering.
2. **Connect your server.** Put in its environment what `keys` printed for it, and the URL above in `RELAY_URL`. The [first page of the project](https://github.com/netunolabs/relay/blob/main/README.md#add-your-server) has a server to start from.
3. **Check the secret of your server,** which `flaw` does not cover. In the folder where you ran `keys`, write the [`netuno-relay.json`](#swap-the-key) below, and run `npx @netunolabs/relay keys` again. If the relay has another `INTERNAL_SECRET`, or none, it says so.
4. **Use your domain,** if you want. In `wrangler.jsonc`:

   ```jsonc
   "workers_dev": false,
   "routes": [{ "pattern": "relay.acme.com", "custom_domain": true }],
   ```

   When it is live, change the `RELAY_URL` of your server: the old URL closes.

**Change the config in `wrangler.jsonc`, not on the dashboard:** each push deploys what is in the file over it. Only the secrets live on the dashboard, in **Settings > Variables and Secrets**.

## What comes turned off

The relay works without these. Each one is a few more lines in `wrangler.jsonc`:

| What | What to add |
| --- | --- |
| **Metrics** | First turn on [Analytics Engine](https://dash.cloudflare.com/?to=/:account/workers/analytics-engine) in your account, or the deploy fails. Then add `"analytics_engine_datasets": [{ "binding": "METRICS", "dataset": "realtime" }]` |
| **A limit on how often a person tries to enter** | `"ratelimits": [{ "name": "ADMISSIONS", "namespace_id": "1001", "simple": { "limit": 30, "period": 10 } }]`. The `namespace_id` is a number that no other Worker of the account uses |
| **Agents** | `AGENT_URL` in `vars`, with the URL of the handler in your server, and a secret of 32 characters or more: `CALLBACK_SECRET` on the dashboard and in `secrets.required`, and the same value in the `RELAY_CALLBACK_SECRET` of your server |

[Who answers for an agent](https://github.com/netunolabs/relay/blob/main/packages/server/README.md#answer-as-an-agent) says what that handler does.

## Swap the key

In the folder where you ran `keys`, say where the relay is, in a `netuno-relay.json`. Without it, the command cannot see if the new key is already live, and the swap stays at step 1:

```json
{
  "name": "<name>",
  "origins": ["https://app.acme.com"],
  "url": "https://<name>.<your subdomain>.workers.dev"
}
```

```sh
npx @netunolabs/relay keys add
npx @netunolabs/relay keys show --ci   # the new TICKET_PUBLIC_KEYS, for the dashboard
npx @netunolabs/relay keys             # checks the live relay, and says how long to wait
npx @netunolabs/relay keys show        # the new key, for your server
npx @netunolabs/relay keys             # says how long to wait, and which key to drop
npx @netunolabs/relay keys drop <kid>
npx @netunolabs/relay keys show --ci   # without the old one, for the dashboard
```

- **You deploy on the dashboard:** paste the value in **Settings > Variables and Secrets**, without the quotes, and click **Deploy**. Where the command says `npx @netunolabs/relay deploy`, this is what it asks for.
- **Do not run `npx @netunolabs/relay deploy` in that folder.** It would put another config over yours, until your next push.
- **If the key leaked,** do not wait. Run `npx @netunolabs/relay keys add` and `npx @netunolabs/relay keys drop <kid> --force`, and paste on the dashboard what `npx @netunolabs/relay keys show --ci` prints. Then change the key of your server at once. Whoever entered with the old one drops within a few minutes, when each room moves to the new version.

## Update

Raise the version of `@netunolabs/relay` in `package.json`, and push. If the new version has another class, copy `durable_objects` and `exports` from `node_modules/@netunolabs/relay/dist/worker/wrangler.jsonc` to your `wrangler.jsonc`.
