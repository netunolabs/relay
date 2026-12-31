import { defineConfig } from "tsdown"
import { listBundled } from "../../scripts/src/bundled.ts"

export default defineConfig({
  entry: {
    index: "src/index.ts",
    doc: "src/doc.ts",
    memory: "src/memory.ts",
    node: "src/node.ts",
    "postgres/index": "src/postgres/index.ts",
    protocol: "src/protocol.ts",
    "testing/index": "src/testing/index.ts",
  },
  tsconfig: "tsconfig.build.json",
  platform: "neutral",
  target: "es2023",
  dts: true,
  sourcemap: true,
  deps: { onlyBundle: [], neverBundle: [/^node:/] },
  plugins: [listBundled("server")],
  copy: [{ from: "src/postgres/schema.sql", to: "dist/postgres" }],
})
