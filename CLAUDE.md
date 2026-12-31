# Netuno Relay

Realtime rooms on Cloudflare: one Worker, one Durable Object per room, and three packages on npm. The [README](README.md) is what people who use it read, and [CONTRIBUTING.md](CONTRIBUTING.md) has [the map of the folders](CONTRIBUTING.md#find-your-way), the commands and the checks.

The repository is public: no secret, internal URL, customer data or name of a private repository in the code, commits, pull requests or issues. Everything is in English, with invented content and `acme.com` in the examples.

This file has the rules. Add what would make someone act differently tomorrow, in one line, in place of the line that aged. The why goes in the commit.

## Rules

- **The contract comes first.** What crosses a connection or a signed call is defined in `packages/contract/`, once, and the Worker and the packages import it. The client and the server never import the Worker.
- **Old and new live together.** A deploy takes minutes, a tab stays open for days, and a server updates on its own. A new frame, field or code must be ignored safely by the side that does not know it, in both directions.
- **The SQLite of a room only gains things.** Migrations add, and never rename or drop: a rollback opens the rooms that the new version has already changed.
- **Names on the wire and in the cloud do not follow the brand.** `realtime.v1`, `x-realtime-*`, the `realtime_*` tables and the class names of the Durable Objects are in live relays. Do not rename them.
- **Every public name is reviewed.** `scripts/names.json` is the list, and `just pack --names` accepts a new one.
- **The packages carry almost nothing.** A new runtime dependency needs a strong reason. The client has a size limit for each entry point, in `scripts/tests/size.test.ts`.
- **The content of a room is not for the logs.** Log lines, metrics and errors carry ids, sizes and codes, never what people wrote, a ticket or a key.
- **An error says what to do.** In the CLI: `relay: <what happened>: <what to do>`.
- **A test proves a behavior from the outside.** Provoke time and faults instead of waiting for them. A test that fails once in a while has a bug, in it or in the code.
- **What people copy uses only the packages.** `examples/` and `templates/` never import from the workspace.
- **One word for each thing:** room, person, ticket, level, doc, conversation, answer, turn, event, presence. [The concepts](docs/concepts.md) define them.

## Writing

Plain, short English, in the present tense, for someone who has never heard of the project. No em dashes and no marketing words. Always `npx @netunolabs/relay`: without the scope, `relay` on npm is another package. A number has its source, and a price or a limit of Cloudflare has the date of the check.

The default is no code comment. [CONTRIBUTING.md](CONTRIBUTING.md#comments) says when one is worth it.

## Before you call it done

`just check`, plus the commands for what you touched: `just docs` for a page, `just pack` for a public name, `just browser` for the client, `just outside inspect` for the screen. `just` alone lists them all. A change that people notice also needs [a changeset](CONTRIBUTING.md#say-what-changed).

Node comes from nvm (version in `.nvmrc`). In a shell that is not interactive it may be missing from `PATH`: the `just` commands find it.
