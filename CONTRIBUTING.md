# Contributing to Netuno Relay

Issues and pull requests are welcome, in English. For a security problem, do not open an issue: follow [SECURITY.md](SECURITY.md).

- **A bug:** open an issue with the version and the shortest steps that show it.
- **A small fix:** go straight to a pull request.
- **A new name, option or frame, or another way to do something:** open an issue first, so that we agree on the idea before you write code.

## Run it from the source

You need Node 26, from 26.13 on, pnpm 12.23.0 and [just](https://just.systems). There is no account and no secret to ask for.

```sh
just install
just dev      # a room at http://127.0.0.1:8790: open it in two tabs
```

`just dev` starts the Worker, an API that keeps the rooms in memory, and a test page with a doc, conversations and an agent with a script. The URL of the page says who enters: `?name=ana`, `&space=x`, `&page=y`, `&level=read`. `MODE=embedded` or `MODE=none` before the command changes [the mode](README.md#who-keeps-the-rooms).

`just start` runs `relay start` from the source instead, with the rooms in `packages/cli/.relay`. For the inspect screen, run `just screen` before it.

To try your change in an app of yours, install the packages that npm would give you:

```sh
just pack
cd ../my-app
npm install ../relay/dist/netunolabs-relay-client-*.tgz
npm install -D ../relay/dist/netunolabs-relay-[0-9]*.tgz
```

## Find your way

| Folder | What is in it |
| --- | --- |
| `packages/contract/` | What the relay and the packages agree on: names, tickets, signed calls, frames and codes. It goes inside the packages |
| `packages/worker/` | The Worker: the entrance (`index.ts`), the room (`room/`), the doc (`doc/`), the conversations (`conversation/`), who keeps the rooms (`upstream/`, `archive/`) and where each person can be (`people/`) |
| `packages/client/`, `packages/server/`, `packages/cli/` | The three packages on npm. The compiled Worker and the inspect screen go inside the last one |
| `packages/inspect/` | The screen of `relay inspect` |
| `e2e/` | The test page, the reference API (`src/api/`), the scenarios, and the proof from the outside (`src/outside/`) |
| `examples/`, `templates/`, `terraform/` | What people copy: the React app, the project of the deploy button, and the module |
| `docs/` | The pages for the people who use the relay |
| `scripts/` | The build of the packages, the check of the docs, and the release |

Inside a room, in `packages/worker/src/`:

- **The door** (`room/door.ts`) checks the ticket, keeps who is here, applies the limits and kicks. It keeps no content.
- **The room** (`room/room.ts`) opens each block when someone uses it, and shares one SQLite and one alarm between them. When it goes cold, it deletes itself.
- **A block** (`room/block.ts`) is the doc or one conversation. It numbers its own entries and delivers them in order, in its own queue, so one that is refused does not hold the others.
- **A message is saved before the others see it. An edit of the doc, after.** The room passes each edit on at once, and saves the edits of each author together, every 2 seconds. If it crashes before that, the tab sends them again.
- **The SQLite of a room only gains things.** During a deploy the old and the new code run side by side, and a rollback finds rooms that the new one has already changed.

## Test your change

Every change in behavior needs a test. Run the part that you touched, and `just check` before the pull request:

```sh
just format         # fixes the formatting
just test client    # only the tests of packages/client
just check          # lint, types, all the tests, the build and the local e2e
```

| Command | What it proves | It also needs |
| --- | --- | --- |
| `just test [packages]` | Each package. The tests of the Worker run in `workerd`, Cloudflare's runtime | |
| `just e2e` | The room scenarios, with random edits and a relay killed while two people type, in the three modes. `MODE=api` runs one | |
| `just browser [part of a name]` | What only a browser shows: cursors, undo, two editors, tabs with no network | Chrome |
| `just pack` | The three packages as npm would give them: names, types, licenses and size | |
| `just docs` | The links, names, commands and samples of these pages | |
| `just outside [proof]` | The packages installed with `npm` in another folder: the React example, the inspect screen, a server in Node, and the way from `start` to `deploy` on a fake Cloudflare | Chrome, the network |
| `just terraform` | The module, on a fake Cloudflare | Terraform 1.11 or later. To use the module, 1.9 is enough |
| `just audit` | Known vulnerabilities in what ships | The network |
| `just ci-lint`, `just secrets-scan` | The workflows and the shell scripts, and secrets in the commits | Docker |

With `RELAY_E2E_DB=<url>`, the server package and `just e2e` use that Postgres. Without it, the tests of simultaneous writes are skipped, and `just e2e` keeps the rooms in memory.

### Public names

`scripts/names.json` lists every name that the packages export, and `just pack` fails when it changes. If you meant it, run `just pack --names` and commit the file: it is part of what we review. When a dependency that goes inside a package changes, run `just pack --notices`.

### Comments

The default is no comment: names, types and tests say what the code does. A comment says what the code cannot: a trap, the reason for something that looks wrong, or a contract with something outside the file. At most 2 lines and 160 characters, in the present tense.

## Write the docs

If your change makes a page wrong, fix the page in the same pull request. `just docs` checks that:

- links and anchors resolve inside the repository. The READMEs of the three packages use whole URLs, because npm shows them too;
- names in backticks exist in the packages, and commands and options exist in the CLI and in the `justfile`;
- the samples have valid types against the packed packages.

A `ts`, `tsx`, `js` or `mjs` block that starts with a path in a comment, such as `// src/App.tsx`, is a whole file and is always checked. For a piece of a file, write a mark in the line above the fence. It says where the piece lives, and which names it uses without declaring:

````md
<!-- check page: toast -->
```tsx
useRoomIssue((issue) => toast(issue.code))
```
````

A `page` finds the client package, React, Tiptap, and a `room`, a `client` and a `doc` around it. A `server` finds the server package, and a `relay`, a `room` and a `request`. [`scripts/samples/`](scripts/samples) has the lists, and `just docs --unmarked` shows the pieces that nobody marked.

## Say what changed

The three packages always have the same version, and [Changesets](https://github.com/changesets/changesets) decides the next one. When people who use the packages will notice your change, add a note:

```sh
just changeset
```

It asks which packages changed, and how much, and writes a file in `.changeset/` that goes in your pull request:

- **Name the package that people install.** A change in the Worker, or in the inspect screen, is a change in `@netunolabs/relay`. One in `packages/contract/` is a change in the packages where people see it.
- **`patch`** for a fix, and **`minor`** for anything new or anything that breaks. While the version is 0.x there is no `major`.
- **Write for someone who will read it in the release notes:** what they can do now, or what they have to change.

Docs, tests, examples and the CI need no note.

## Open the pull request

We squash on merge, and the title becomes the commit on `main`. Write it as a [Conventional Commit](https://www.conventionalcommits.org), such as `fix: keep the cursor after a reconnection`.

A maintainer approves the CI run of a pull request from outside. The jobs run at the same time, with no secret, and each one calls a command that you can run:

| Check | Command |
| --- | --- |
| `repo / secrets` | `just secrets-scan <base> <head>` |
| `repo / lint` | `just ci-lint` |
| `static` | `just lint`, `just typecheck`, `just changesets` and `just build` |
| `test / <group>` | `just test <packages>`, with a Postgres for the server |
| `e2e / <mode>` | `MODE=<mode> just e2e`, with a Postgres for `api` |
| `browser` | `just browser` |
| `pack` | `just pack` |
| `docs` | `just docs` |
| `outside / <proof>` | `just outside <proof>`. The server in Node also runs on Node 22.19 |
| `terraform` | `just terraform` |
| `audit` | `just audit` |
| `ci / ready` | All of the above passed. It is the only one that the merge asks for |

[RELEASING.md](RELEASING.md) says how the change gets to npm.

By contributing, you agree that your work is released under the [MIT license](LICENSE), and that you follow the [code of conduct](CODE_OF_CONDUCT.md).
