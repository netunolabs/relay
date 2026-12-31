# relay inspect

The screen that shows a relay from the inside: who is in each room, what the room keeps, every frame and every call, and a button for each fault of the cloud. To use it, run [`npx @netunolabs/relay inspect`](../cli/README.md#inspect). This page is for those who change it.

This package only has the page. Its build is static and goes inside the CLI, which serves it at `/_inspect`, on the same port as `relay start`.

```sh
just screen   # builds dist/, which `just start` serves
just start    # a relay with that screen, at http://127.0.0.1:8790/_inspect
```

To see each change at once, leave `just start` running and open the dev server at `http://127.0.0.1:8791/_inspect/`. It passes the API and the WebSocket on to the relay in `RELAY_URL`, which is `http://127.0.0.1:8790` by default:

```sh
pnpm --filter @netunolabs/relay-inspect dev
pnpm --filter @netunolabs/relay-inspect test
```

The proof of the screen is `just outside inspect`, and `just outside inspect-api` for the `api` mode: the CLI installed from its `.tgz`, two tabs of the example, and every button. `SHOTS=<folder>` keeps the screenshots. The [`screen.webp`](screen.webp) of the first page is the one called `frames-and-faults`.

## Where each thing is

| Folder | What is in it |
| --- | --- |
| `src/api/` | The routes and the live channel. The contract is the [`protocol.ts`](../cli/src/inspect/protocol.ts) of the CLI |
| `src/state/` | What the screen knows about `start`, the URL, and the lists that grow live |
| `src/timeline/` | The list of thousands of rows: the window, the scroll, the filters and the pause |
| `src/lists/`, `src/room/`, `src/chaos/`, `src/shell/`, `src/parts/` | The views, and what they share |
| `src/components/ui/`, `src/lib/`, `space-ui.vite.ts` | Copied from [space-ui](https://github.com/netunolabs/space-ui) `v0.12.0`, with no change |

To bring another component of the kit, run `npx shadcn@latest add @space-ui/<name>`. The version is in `components.json`, and all of them go up together.

## What must not break

- **The screen opens with no internet, and its CSP lets nothing out.** Fonts and icons go in the package, with no `style` and no `script` inside the HTML.
- **Everything that comes from outside enters as text.** The names of rooms and people, the frames and the messages can hold anything.
- **Reading what is inside a room wakes it.** The screen says so first, and only reads when someone asks.
- **The state goes in the URL:** the room, the view, the filters, the open row, the tab that the faults act on. A link shows the same to whoever opens it. The screen does not wait for the URL: Chrome stops changing it while a key is held down.
- **On the live relay, what the cloud does not tell does not show as zero.**
