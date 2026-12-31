# Netuno Relay: the docs

Netuno Relay adds realtime rooms to your app: who is here, a doc that people edit together, and conversations where agents answer. It runs on your computer with one command, and on your own Cloudflare account with another:

```sh
npx @netunolabs/relay start     # on your computer, with no account
npx @netunolabs/relay deploy    # on your Cloudflare account
```

## Read in this order

1. [The README](../README.md) opens a room in two tabs.
2. [Concepts](concepts.md) says what a room, a ticket and a mode are, and what is kept where.
3. [Your server](your-server.md) is the contract: what your server answers, how each call is signed, and what happens on a retry.
4. [Deploy](deploy.md) puts it on your Cloudflare account, with the command, with the button, or with Terraform around it.
5. [Limits and errors](limits-and-errors.md) lists every limit, close code, status and error.

What it costs is in [the README](../README.md#cost-and-limits), with the prices of Cloudflare.

Then keep the README of the package you use at hand: [the browser](../packages/client/README.md), [your server](../packages/server/README.md) or [the command](../packages/cli/README.md).

## With a relay that is live

| Guide | When |
| --- | --- |
| [Update](update.md) | A new version is out |
| [Undo a deploy](rollback.md) | The new version broke something |
| [Swap a key](rotate-key.md) | From time to time, or now if it leaked |
| [Use your own domain](custom-domain.md) | You want `relay.acme.com` instead of `workers.dev` |
| [Change the mode](change-mode.md) | Something else is going to keep the rooms |
| [Read an alert](read-an-alert.md) | An e-mail arrived, or nobody turned the alerts on yet |
| [Limit what you spend](spend-limit.md) | Before you open it to the public |
