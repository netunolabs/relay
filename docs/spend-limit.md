# Limit what you spend

**When:** before you open the relay to the public, on a paid plan. On the Free plan there is no bill: past a limit of the day, the relay stops until 00:00 UTC.

These limits belong to your Cloudflare account, and not to the relay. They cover every Worker in it.

## 1. An alert, which stops nothing

In the Cloudflare dashboard: **Manage Account > Billing > Billable Usage > Create budget alert**. Choose a value in dollars and who gets the e-mail. It compares that value with what you have spent on usage in this billing period, in the whole account. Start with this one: it is the only one that also counts the logs and the data that the rooms keep.

## 2. A limit, which stops

In **Billing > Spend Management** there is a limit for Workers and another for Durable Objects. The relay spends on both. Choose **Edit the spending limit**, put a value in **Monthly limit (USD)**, and save. A limit made in the dashboard has no e-mail address, and stops the relay without telling you. To get an e-mail at 80% and at 100% of it, [update the policy with Cloudflare's `cf` command](https://developers.cloudflare.com/billing/manage/spend-management/cli/#update-a-policy) and a `--notification-email`.

**Know what a limit does to the people in a room before you turn it on.**

| Limit | What happens when you reach it |
| --- | --- |
| Workers | Nobody enters a room. The browser gets Cloudflare's error 1103 |
| Durable Objects | Nobody enters a room, and whoever drops does not come back. A room that is already open cannot save anything: someone who writes in the doc loses the connection, and the page keeps saying that there is something to save |

Use it against a disaster: set it well above what you spend in a full month, and set the alert well below it.

It is not instant, so the bill can pass the limit by a little. The fee of the plan is separate.

## Come back from the limit

Raise the limit or remove it on the same screen, or wait for the next billing period. It takes a few minutes. Then run `npx @netunolabs/relay smoke`.

**After more than 7 days at the limit of Durable Objects,** some rooms do not wake on their own. While it blocks them, Cloudflare deletes the alarms that are more than 7 days late. A room that still had something to deliver goes on when someone opens it, or when your server calls it.

## How to know it worked

- The alert and the two limits show in the dashboard with the right values, and the alert with the right e-mail address.
- When the alert arrives, `npx @netunolabs/relay stats` shows what is making the usage.

What Cloudflare does here is from its own pages, checked on 30 December 2026: [budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/), [spend management](https://developers.cloudflare.com/billing/manage/spend-management/) and [the limit of Durable Objects](https://developers.cloudflare.com/durable-objects/platform/spend-management/).
