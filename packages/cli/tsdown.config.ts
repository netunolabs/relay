import { cpSync } from "node:fs"
import { defineConfig } from "tsdown"
import {
  folderOf,
  listBundled,
  writeBundled,
} from "../../scripts/src/bundled.ts"
import { buildInto } from "./src/compile.ts"

export default defineConfig({
  entry: {
    ...{ bin: "src/bin.ts", config: "src/config.ts" },
    ...{ worker: "src/worker.ts", wrangler: "src/wrangler.ts" },
    // A separate process: `reader.ts` looks for it next to itself.
    "reader-child": "src/inspect/disk/reader-child.ts",
  },
  tsconfig: "tsconfig.build.json",
  platform: "node",
  target: "node22.19",
  fixedExtension: false,
  dts: { entry: ["src/*.ts", "!src/bin.ts"] },
  deps: {
    onlyBundle: ["jose", "yjs", "y-protocols", "lib0"],
    onlyImport: ["miniflare"],
  },
  plugins: [
    listBundled("cli"),
    {
      // The package ships the Worker already built, and `compile.ts` would make people install esbuild.
      name: "without-compiler",
      load: {
        filter: { id: /\/cli\/src\/compile\.ts$/ },
        handler: () =>
          'export const compile = () => { throw new Error("the package came without the built Worker: install it again") }',
      },
    },
  ],
  hooks: {
    async "build:done"() {
      const files = await buildInto("dist/worker")
      // `keepNames` leaves an esbuild helper in the Worker that no input file accounts for.
      writeBundled("worker", [...files, `${folderOf("esbuild")}/lib/main.js`])
      cpSync("../inspect/dist", "dist/inspect", { recursive: true })
    },
  },
})
