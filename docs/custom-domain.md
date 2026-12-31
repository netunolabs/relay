# Use your own domain

**When:** you want `relay.acme.com` in place of `acme-relay.<account>.workers.dev`. The Worker has to be live, and the domain has to be in a zone of the same Cloudflare account. If the name already has a CNAME record, remove it first.

Choose one owner for the domain: the command or Terraform, never both.

## With the command

In `netuno-relay.json`:

```json
{
  "name": "acme-relay",
  "origins": ["https://app.acme.com"],
  "url": "https://relay.acme.com",
  "customDomain": true
}
```

```sh
npx @netunolabs/relay deploy
```

Cloudflare makes the DNS record and the certificate.

**If the domain does not connect**, because it is in another account or your API token cannot change it, the new version is already live and `workers.dev` is already closed: nobody enters. Fix it and run the command again, or [go back to `workers.dev`](#go-back-to-workersdev).

## With Terraform

The [module](../terraform/README.md) makes the domain, the rule that limits each IP, and the alerts. After `apply`, put only the `url` in `netuno-relay.json`, without `customDomain`, and run `npx @netunolabs/relay deploy`.

## Change your app's server

**Change `RELAY_URL` to the new URL as soon as the deploy ends.** A ticket says which URL it is for. The relay now refuses the ones for the old URL, and `workers.dev` is closed.

## How to know it worked

- `deploy` ends with the new URL. A new domain waits for its certificate: if the time runs out, run `npx @netunolabs/relay smoke` a little later.
- `npx @netunolabs/relay keys show` prints the new URL in `RELAY_URL`.
- A new tab enters a room.

## Go back to `workers.dev`

1. Remove `url` and `customDomain` from `netuno-relay.json`, and run `npx @netunolabs/relay deploy`. It prints the URL.
2. Change `RELAY_URL` on your app's server to that URL.
3. **Remove the domain by hand**, in the Cloudflare dashboard: your Worker > **Settings > Domains & Routes**. The deploy leaves it there. Until you remove it, it answers `/healthz` and refuses the tickets for the new URL. If Terraform made it, remove `hostname` from the module.

The certificate stays. To delete it, go to **SSL/TLS > Edge Certificates** of the zone.

The rules of a domain are Cloudflare's, from [its page](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), checked on 30 December 2026.
