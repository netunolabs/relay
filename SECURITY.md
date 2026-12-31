# Security policy

## Report a vulnerability

Do not open a public issue. Use GitHub's private form: [report a vulnerability](https://github.com/netunolabs/relay/security/advisories/new). Only the maintainers see the report, and we reply there.

Tell us the version, the mode, how to reproduce the problem, and what an attacker gains. The best report is a script that runs against `relay start`. Test on your computer or on a relay of your own, never on someone else's.

## What is in scope

A room holds what people write, and a ticket decides who enters. So these must never happen:

- someone enters a room with no ticket, or with one that is forged, changed, expired, already used, or for another room;
- a person with the level `read` writes;
- a person who was kicked stays, or comes back with a ticket from before the kick;
- someone writes as another person, or as an agent;
- a page whose origin is not in `origins` enters a room;
- the relay, or `relay.handler`, accepts a call whose signature is forged, changed or expired;
- one person goes past [the limits](docs/limits-and-errors.md) and takes the room down for the others;
- a ticket, a key or what people wrote gets to the logs, the metrics or an error;
- a site that you visit reads or changes a room on your computer, through `relay start` or the inspect screen. Both listen only on `127.0.0.1`;
- `relay deploy` or `relay keys` sends a key anywhere but your Cloudflare account, or leaves it where git finds it.

A problem in how we publish the npm packages is also in scope.

## What is not

- **Your permissions.** `authenticate` and `levelOf` are yours, and the relay believes them.
- **What people in the same room see of each other.** A room is one level of access. If two people cannot see the same things, give them different rooms.
- **`devTicket`,** which gives a ticket to whoever asks on your computer. It does not exist on a live relay.
- **Whoever has your keys or your Cloudflare account.** If a key leaked, [swap it](docs/rotate-key.md#it-leaked-people-leave-and-come-back).
- **What a flood of traffic costs you.** [Limit what you spend](docs/spend-limit.md), and put [a limit by IP](terraform/) in front.
- **What an agent answers,** or what someone convinces it to say. The relay passes the words on.

## Supported versions

Only the latest release gets security fixes: [how to update](docs/update.md).

`@netunolabs/relay` carries other packages already compiled, such as Yjs, jose and React, and `npm audit` in your project does not see them. We check them every day, and a fix is a new release.
