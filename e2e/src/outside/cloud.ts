import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer as createWeb, type IncomingMessage } from "node:http"
import { createServer as createSecure } from "node:https"
import { type AddressInfo, createServer } from "node:net"
import { join } from "node:path"
import { json } from "node:stream/consumers"
import { MIN_WRANGLER } from "../../../packages/cli/src/cloud/wrangler.ts"
import { Engine } from "../../../packages/cli/src/local/engine.ts"
import { forward } from "../../../packages/cli/src/local/forward.ts"
import { Outbound } from "../../../packages/cli/src/local/outbound.ts"
import { runtimeOf } from "../../../packages/cli/src/local/runtime.ts"
import type {
  SecretName,
  WranglerConfig,
} from "../../../packages/cli/src/wrangler.ts"
import { tunnel } from "../tunnel.ts"
import type { Place } from "./place.ts"

/** What `relay deploy` gave to wrangler. */
interface Sent {
  config: WranglerConfig
  secrets: Record<SecretName, string>
  tag: string
}

/** The first byte from whoever opens an encrypted connection. */
const HELLO = 0x16

const WRANGLER = `
const { appendFileSync, readFileSync } = require("node:fs")
const args = process.argv.slice(2)
const after = (name) => args[args.indexOf(name) + 1]
const read = (name) => JSON.parse(readFileSync(after(name), "utf8"))
const { FAKE_CLOUD, WRANGLER_OUTPUT_FILE_PATH: report } = process.env
const tell = (entry) => appendFileSync(report, JSON.stringify({ version: 1, ...entry }) + "\\n")
async function list() {
  if ((await fetch(FAKE_CLOUD)).ok) return
  tell({ type: "command-failed", code: 10007, message: "This Worker does not exist on your account." })
  process.exitCode = 1
}
async function deploy() {
  const sent = { config: read("--config"), secrets: read("--secrets-file"), tag: after("--tag") }
  const res = await fetch(FAKE_CLOUD, { method: "POST", body: JSON.stringify(sent) })
  if (!res.ok) throw new Error("the fake cloud did not deploy the Worker")
  tell({ type: "deploy", targets: [] })
}
args[0] === "deployments" ? list() : deploy()
`

const opened = async (server: ReturnType<typeof createServer>, port = 0) => {
  await once(server.listen(port, "127.0.0.1"), "listening")
  return (server.address() as AddressInfo).port
}

/** The relay refuses what arrives without encryption, and it was our own door that removed it. */
function sealed(req: IncomingMessage) {
  req.headers["x-forwarded-proto"] = "https"
  req.rawHeaders.push("X-Forwarded-Proto", "https")
  return req
}

/** The Cloudflare of `relay deploy`, on this computer: the Worker it deploys runs, with https. */
export class Cloud {
  readonly url: string
  /** What an app needs in the environment to deploy here, and not to the account of whoever runs it. */
  readonly env: Record<string, string>
  private engine: Engine | undefined
  private readonly folder: string

  private constructor(folder: string, port: number, desk: number) {
    this.folder = folder
    this.url = `https://localhost:${port}`
    this.env = {
      ...{ FAKE_CLOUD: `http://127.0.0.1:${desk}`, HOME: folder },
      ...{ CLOUDFLARE_API_TOKEN: "fake", CLOUDFLARE_ACCOUNT_ID: "" },
      NODE_EXTRA_CA_CERTS: join(folder, "cert.pem"),
    }
  }

  static async open(place: Place): Promise<Cloud> {
    const folder = place.folder("cloud")
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")]
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
        ...["-subj", "/CN=localhost", "-keyout", key, "-out", cert],
        ...["-addext", "subjectAltName=DNS:localhost"],
      ],
      { stdio: "ignore" },
    )
    const pair = { key: readFileSync(key), cert: readFileSync(cert) }
    const secure = createSecure(pair, async (req, res) => {
      const { engine } = cloud
      if (engine) await forward(sealed(req), res, engine.url)
      if (!res.headersSent) res.writeHead(502).end()
    }).on("upgrade", (req, socket, head) => {
      const { engine } = cloud
      if (!engine) return socket.destroy()
      tunnel(Number(engine.url.port))(sealed(req), socket, head)
    })
    const plain = createWeb((_, res) => res.writeHead(403).end())
    // As on the edge of Cloudflare, the same address answers with and without encryption.
    const door = createServer((it) => {
      it.on("error", () => {}).once("data", (first) => {
        it.pause().unshift(first)
        const server = first[0] === HELLO ? secure : plain
        server.emit("connection", it)
        // TLS only takes the connection on the next tick: before it, what already came would be lost.
        process.nextTick(() => it.resume())
      })
    })
    const desk = createWeb(async (req, res) => {
      // Whether there is a Worker: the first deploy of a folder asks this.
      if (req.method === "GET")
        return void res.writeHead(cloud.engine ? 200 : 404).end()
      const isUp = await cloud.receive((await json(req)) as Sent).then(
        () => true,
        (e) => void console.error(e),
      )
      res.writeHead(isUp ? 200 : 500).end()
    })
    const cloud = new Cloud(folder, await opened(door), await opened(desk))
    place.onClear(async () => {
      door.close()
      desk.close()
      await cloud.engine?.stop()
    })
    return cloud
  }

  /** The wrangler of this app becomes one that delivers here. */
  serve(app: string) {
    const dir = join(app, "node_modules/wrangler")
    mkdirSync(dir)
    const bin = { wrangler: "./bin.cjs" }
    const manifest = { name: "wrangler", version: MIN_WRANGLER, bin }
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest))
    writeFileSync(join(dir, "bin.cjs"), WRANGLER)
  }

  /** The rooms stay on disk: the new version finds them where the last one left them. */
  private async receive({ config, secrets, tag }: Sent) {
    const old = this.engine
    this.engine = undefined
    await old?.stop()
    const code = readFileSync(config.main, "utf8")
    const vars = { ...config.vars, VERSION: tag }
    this.engine = await Engine.start({
      worker: runtimeOf({ ...config, vars }, secrets, code),
      state: join(this.folder, "state"),
      outbound: new Outbound({ api: null, agent: null }),
      ...{ heard() {}, warned: console.error },
    })
  }
}
