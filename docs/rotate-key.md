# Swap a key

This is what others call a key rotation. **When:** from time to time, when someone who knew the key leaves the team, or now, if it leaked.

Run everything in the folder with `.relay/cloud.json`. At any point, `npx @netunolabs/relay keys` says which step you are on and how long is left.

## With time: nobody leaves

```sh
npx @netunolabs/relay keys add        # makes the new one, next to the old one
npx @netunolabs/relay deploy          # the relay accepts both. Wait 10 minutes
npx @netunolabs/relay keys show       # the new one, for your app's server. Wait 75 minutes
npx @netunolabs/relay keys drop <kid> # removes the old one from this folder
npx @netunolabs/relay deploy          # and from the live relay
```

`<kid>` is the name of the old key, which `keys` shows. Both waits are needed: 10 minutes until every room accepts the new key, and 75 until the last person who entered with the old one has come back with the new one. Before that, `drop` refuses.

## It leaked: people leave and come back

```sh
npx @netunolabs/relay keys add
npx @netunolabs/relay keys drop <kid> --force
npx @netunolabs/relay deploy --immediate
npx @netunolabs/relay keys show
```

Put the new key on your app's server right after. Until then, nobody enters.

## If your CI deploys

The folder with the keys has to know where the relay is. Put the `url` in its `netuno-relay.json`, next to `name` and `origins`. Without it, `keys` never leaves step 1.

Where this page says `npx @netunolabs/relay deploy`, do this:

1. Update the secrets of the CI with what `npx @netunolabs/relay keys show --ci` prints, without the quotes.
2. Run its deploy, with `--immediate` if the key leaked.
3. Run `npx @netunolabs/relay keys`. It asks the live relay which keys it accepts, and the wait counts from there.

## The key of the smoke test leaked

`deploy` and `smoke` sign their tickets with a key of their own. Your CI has it too, in `SMOKE_KEY`. It only opens rooms whose name starts with `test:`, so nobody leaves when you replace it, and your app's server does not change:

```sh
npx @netunolabs/relay keys drop smoke
npx @netunolabs/relay deploy
```

The first line puts another key, with another name, in the place of the one that leaked. When the deploy is live, the relay refuses every ticket of the old one. Someone who is already in a test room drops within a few minutes, when that room moves to the new version. With `--immediate` they drop now, and everyone else reconnects.

## How to know it worked

- `npx @netunolabs/relay keys` says that no swap is under way, and names the new key.
- `npx @netunolabs/relay smoke` passes, and a new tab enters a room.
- The new copy of `.relay/cloud.json` is in your password manager.

## The two secrets

Everything above swaps the ticket key. You change the two secrets by hand, one at a time:

| On your app's server | In `.relay/cloud.json` | Who receives it |
| --- | --- | --- |
| `RELAY_INTERNAL_SECRET` | `secret` | The relay, when your server calls it |
| `RELAY_CALLBACK_SECRET` | `callbackSecret` | Your server, when the relay calls it. It exists only in `api` mode, or with an `agentUrl` |

The new value has 32 characters or more, and no comma:

```sh
node -p "require('crypto').randomBytes(32).toString('hex')"
```

For a while, whoever receives accepts both, with a comma between them and the new one first: `<new>,<old>`. Nobody leaves.

### `RELAY_INTERNAL_SECRET`

1. Put `"secret": "<new>,<old>"` in `.relay/cloud.json`, and run `npx @netunolabs/relay deploy`.
2. Put only the new one on your app's server.
3. Ten minutes later, leave only the new one in `secret`, and run `npx @netunolabs/relay deploy`.

### `RELAY_CALLBACK_SECRET`

1. Put `<new>,<old>` on your app's server.
2. Leave only the new one in `callbackSecret` in `.relay/cloud.json`, and run `npx @netunolabs/relay deploy`.
3. Ten minutes later, leave only the new one on your app's server.

### In both

- **During the swap, deploy only from the folder that has both.** An older `.relay/cloud.json` passes the check of `deploy`, and would take the new secret down.
- **Keep the old one in your password manager** until the new version has proved itself: a [rollback](rollback.md) needs it.
- **If a secret leaked**, the old one cannot stay. Put only the new one on both sides, starting with who receives it, and use `npx @netunolabs/relay deploy --immediate`. Until both sides have it, your server and the relay do not understand each other, and not even a kick gets through. What people write waits in the rooms.
- **To check it**, run `npx @netunolabs/relay smoke` with the new `secret`, and see that a new message reaches your server.
