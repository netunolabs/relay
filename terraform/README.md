# Netuno Relay in Terraform

This module makes what goes around the Worker of Netuno Relay: the domain, a rule that limits each IP, and two e-mail alerts. The Worker itself still goes with [`npx @netunolabs/relay deploy`](../docs/deploy.md).

It needs Terraform 1.9 or newer, and version 5 of the Cloudflare provider, from 5.30.

## A whole example

Deploy the Worker first: Cloudflare refuses a domain for a Worker that does not exist.

```hcl
terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }
}

# The token comes from CLOUDFLARE_API_TOKEN.
provider "cloudflare" {}

variable "cloudflare_account_id" {
  type = string
}

data "cloudflare_zone" "acme" {
  filter = {
    name    = "acme.com"
    account = { id = var.cloudflare_account_id }
  }
}

module "relay" {
  source = "github.com/netunolabs/relay//terraform?ref=v0.1.0"

  account_id = var.cloudflare_account_id
  worker     = "acme-relay"

  zone_id      = data.cloudflare_zone.acme.zone_id
  hostname     = "relay.acme.com"
  joins_per_ip = 300
  alert_email  = "team@acme.com"
}

output "relay_url" {
  value = module.relay.url
}
```

When the domain is live, put it as `url` in `netuno-relay.json`, without `customDomain`, and run `npx @netunolabs/relay deploy` again. The `workers.dev` URL closes, so [change `RELAY_URL` on your app's server](../docs/custom-domain.md#change-your-apps-server) right after. `customDomain` is for those who do not use Terraform: with it, the deploy would manage the same domain.

## What each variable turns on

| Variable | What it turns on | Without it |
| --- | --- | --- |
| `account_id`, `worker` | Nothing alone: the account, and the `name` in `netuno-relay.json` | Required |
| `hostname` | The domain, with its DNS record and its certificate. Needs `zone_id` | The relay stays on `workers.dev` |
| `joins_per_ip` | The rule per IP: how many times it can try to enter a room every 10 seconds. Needs `zone_id` | Only the limits of the relay itself |
| `alert_email` | The two alerts, by e-mail | Nobody is told |
| `description` | What the dashboard shows in the alerts | `Terraform: the relay module` |

**Before you turn on the rule per IP:**

- **It owns every rate limiting rule of the zone.** Cloudflare has one set of them per zone, and the Free plan takes one rule in it. If your zone already has a rule, leave `joins_per_ip` out and add this one to your set: the expression is in [`rate-limit.tf`](rate-limit.tf).
- **It covers the whole zone.** Another app of yours in the same zone, with paths that start with `/rooms/`, also counts.
- **A whole office goes out through one IP.** Allow six attempts for each person: 300 is enough for 50 people.

The rules of a zone are Cloudflare's, from [its page on Terraform](https://developers.cloudflare.com/terraform/examples-by-product/security/rate-limiting-rules/) and [its plans](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability), checked on 30 December 2026.

## The alerts

They are the same two that `npx @netunolabs/relay alerts` creates, so choose one of the two ways. [Read an alert](../docs/read-an-alert.md) says what each one means and what to do.

## What it returns

`url` is the URL of the relay. `domain`, `rate_limit` and `alerts` are what was made, with the ids. What is off comes back null, and `alerts` comes back empty.

## The token

| Part | Permissions |
| --- | --- |
| The domain | Workers Scripts Edit, in the account. Workers Routes Edit and Zone Read, in the zone |
| The rule per IP | Zone WAF Edit, in the zone |
| The alerts | Notifications Edit and Workers Observability Read, in the account |
