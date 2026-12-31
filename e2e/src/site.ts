import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage } from "node:http"
import { join } from "node:path"
import { json } from "node:stream/consumers"
import type { Mode } from "@netunolabs/relay/config"
import { build } from "esbuild"
import { requestTicket } from "./api/tickets.ts"
import type { TreeNode } from "./api/tree.ts"
import type { Backstage } from "./backstage.ts"
import { startLocal } from "./local-backstage.ts"
import { tunnel } from "./tunnel.ts"

const PAGE = join(import.meta.dirname, "../page")

export interface Site {
  url: string
  backstage: Backstage
  stop(): Promise<void>
}

async function script(): Promise<Uint8Array | undefined> {
  const { outputFiles } = await build({
    entryPoints: [join(PAGE, "main.tsx")],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    sourcemap: "inline",
    write: false,
  })
  return outputFiles[0]?.contents
}

const FILES = new Map<
  string,
  [type: string, read: () => unknown | Promise<unknown>]
>([
  ["/", ["text/html", () => readFileSync(join(PAGE, "index.html"))]],
  ["/style.css", ["text/css", () => readFileSync(join(PAGE, "style.css"))]],
  ["/main.js", ["text/javascript", script]],
])

const PAGE_ROOM = /^wiki:([^:]+):([^:]+)$/

/** Whoever opens a page that does not exist yet creates it. */
async function settle({ tree }: Backstage, room: string) {
  const [, workspace, id] = PAGE_ROOM.exec(room) ?? []
  if (workspace && id)
    await tree.add(workspace, { id, parent: null, kind: "page", name: id })
}

/** The page has no sign-in: each name that arrives becomes someone, with the level it asked for. */
async function enter({ access, url }: Backstage, query: URLSearchParams) {
  const of = (name: string) => query.get(name) ?? ""
  const [room, person] = [of("room"), of("person")]
  const level = of("level") === "read" ? "read" : "write"
  const [session] = await Promise.all([
    access.signIn(person, of("name")),
    access.set(person, room, level),
  ])
  return requestTicket(url, { room, person, session })
}

/** Reads or changes the tree of a workspace. */
async function tend(
  { tree }: Backstage,
  req: IncomingMessage,
  query: URLSearchParams,
) {
  const workspace = query.get("workspace") ?? ""
  if (req.method === "GET") return tree.list(workspace)
  const node = (await json(req)) as TreeNode
  if (req.method === "POST") await tree.add(workspace, node)
  else await tree.rename(workspace, node.id, node.name)
  return null
}

/** Serves the test page for the relay and the API of this backstage, wherever they are. */
export async function serveSite(
  port: number,
  backstage: Backstage,
): Promise<Site> {
  const url = `http://127.0.0.1:${port}`
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? "/", url)
    try {
      const [type, read] = FILES.get(pathname) ?? []
      if (type && read)
        return res.writeHead(200, { "content-type": type }).end(await read())
      const say = (status: number, body: string) =>
        res.writeHead(status, { "content-type": "application/json" }).end(body)
      if (pathname === "/tree") {
        const answer = await tend(backstage, req, searchParams)
        return say(200, JSON.stringify(answer))
      }
      if (pathname !== "/ticket") return res.writeHead(404).end()
      const [ticket] = await Promise.all([
        enter(backstage, searchParams),
        settle(backstage, searchParams.get("room") ?? ""),
      ])
      return say(ticket.status, await ticket.text())
    } catch (e) {
      return res.writeHead(500).end(String(e))
    }
  })
  // The page and the rooms of a local relay share one port: a tunnel publishes only one.
  const relay = new URL(backstage.relayUrl)
  if (relay.hostname === "127.0.0.1")
    server.on("upgrade", tunnel(Number(relay.port)))
  await new Promise<void>((open) => server.listen(port, "127.0.0.1", open))
  const stop = async () => {
    server.close()
    server.closeAllConnections()
  }
  return { url, backstage, stop }
}

/** The page with everything on this machine: the rooms on the next port, and the API after it. */
export async function startLocalSite(
  port: number,
  options: { mode?: Mode; log?: string } = {},
): Promise<Site> {
  const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
  const local = await startLocal(port + 1, { origins, ...options })
  const { backstage, stop } = local
  const site = await serveSite(port, backstage)
  return {
    ...site,
    stop: async () => {
      await site.stop()
      await stop()
    },
  }
}
