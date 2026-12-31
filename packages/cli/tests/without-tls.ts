// Loaded into a CLI process with `--import`: https on this computer becomes http.
import http from "node:http"
import https from "node:https"
import { syncBuiltinESMExports } from "node:module"

const plain = (url: unknown) =>
  `${url}`.replace("https://localhost:", "http://localhost:")

const get = (url: string, options: object, done: () => void) =>
  http.get(plain(url), options, done)
Object.assign(https, { get })
syncBuiltinESMExports()

const { fetch } = globalThis
globalThis.fetch = (url, init) => fetch(plain(url), init)
