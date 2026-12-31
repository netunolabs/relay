import { fileURLToPath } from "node:url"

import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

import { listBundled } from "../../scripts/src/bundled.ts"
import { spaceUi } from "./space-ui.vite.ts"

const START = process.env.RELAY_URL ?? "http://127.0.0.1:8790"

export default defineConfig({
  // Where `relay start` serves the screen.
  base: "/_inspect/",
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  plugins: [react(), tailwindcss(), spaceUi(), listBundled("inspect")],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 8791,
    proxy: {
      "/_inspect/api": START,
      "/_inspect/live": { target: START, ws: true },
    },
  },
  build: {
    sourcemap: false,
    // The CSP of the screen accepts no `data:` URL and no inline script.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    // The screen opens from the same computer: splitting the bundle gains nothing.
    chunkSizeWarningLimit: 800,
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    testTimeout: 20_000,
  },
})
