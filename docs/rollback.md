# Undo a deploy

**When:** the last deploy broke something, or its test room failed.

## The commands

```sh
npx wrangler deployments list --name acme-relay    # what was deployed, and when
npx wrangler rollback --name acme-relay            # back to the previous one
npx @netunolabs/relay smoke                        # check it
```

To go further back, take the version id from the list: `npx wrangler rollback <version id> --name acme-relay`. The list shows the last 10 deployments. For an older one, take the version id from the Worker's **Deployments** page in the Cloudflare dashboard. Cloudflare keeps the last 100 versions within reach.

**Then fix the folder.** The next `relay deploy` sends what is in it, with the same defect. Put the package back (`npm install -D @netunolabs/relay@<previous version>`), or `netuno-relay.json`.

## What goes back with it

**The mode and the secrets do.** Wrangler warns you when a secret changed since that version.

- **A key that leaked works again.** Do not go back to a version from before you dropped it.
- **In the middle of a [key swap](rotate-key.md)**, run `npx @netunolabs/relay keys` after the rollback. It asks the live relay, and says from which step to go on. If the rollback brought back a key that you had dropped, the next `deploy` stops and names it: to drop it again, use `--immediate`.
- **If you had swapped one of the two secrets**, the live relay knows only the old one again, and it and your server stop understanding each other:

  | Secret | What to do |
  | --- | --- |
  | `RELAY_INTERNAL_SECRET` | Put the old one back on your app's server, and `<new>,<old>` in `secret` in `.relay/cloud.json`. `npx @netunolabs/relay smoke` passes again after the next `deploy`. From there, follow [the swap](rotate-key.md#relay_internal_secret) from step 2 |
  | `RELAY_CALLBACK_SECRET` | Put `<new>,<old>` on your app's server. The test room does not cover this one: send a message, and see that it reaches your server |

**The rooms do not.** What people wrote stays, and the previous code reads it.

**Cloudflare refuses one kind of rollback:** to a version from before a Durable Object class was created or deleted. In that case, install the previous package and run `npx @netunolabs/relay deploy`, or wait for the fix.

## How to know it worked

- `curl https://relay.acme.com/healthz` shows the previous `version`.
- `npx @netunolabs/relay smoke` passes.
- `npx @netunolabs/relay stats 10` no longer shows the error.

The rules of a rollback are Cloudflare's, from [its page](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), checked on 30 December 2026.
