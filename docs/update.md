# Update

**When:** a new version of Netuno Relay is out. The three packages go together: move all of them to the same version.

## The commands

1. **Your app's server first.** The new one understands both the old relay and the new one.

   ```sh
   npm install @netunolabs/relay-server@latest
   ```

   Deploy your server.

2. **Then the relay**, in the folder with `netuno-relay.json`. `--dry-run` shows what is live and what would go.

   ```sh
   npm install -D @netunolabs/relay@latest
   npx @netunolabs/relay deploy --dry-run
   npx @netunolabs/relay deploy
   ```

3. **Your page last.**

   ```sh
   npm install @netunolabs/relay-client@latest
   ```

   Deploy your page.

A quiet room moves to the new code the next time it wakes, and its connections stay open. A room that stays busy for 5 minutes restarts: its tabs reconnect by themselves, and an answer in progress with no [`mark`](../packages/server/README.md#answer-as-an-agent) ends with `restart`. The rules are Cloudflare's, from its pages on [code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) and [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), checked on 30 December 2026.

**You deployed with the button?** Instead of step 2, raise the version of `@netunolabs/relay` in the `package.json` of your repository, and push. The [template](../templates/cloudflare/README.md) says what to do when a version brings a new class.

## How to know it worked

- `deploy` ends with the URL of the relay, after an `ok` on every line of the test room.
- `curl https://relay.acme.com/healthz` shows the version of the package in `release`, and `"flaw":null`.
- If something got worse, [go back](rollback.md).
