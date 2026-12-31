import { defineConfig } from "tsdown"
import { listBundled } from "../../scripts/src/bundled.ts"

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "doc/index": "src/doc/index.ts",
    "react/index": "src/react/index.ts",
    "react/doc": "src/react/doc.ts",
    socket: "src/socket.ts",
    "tiptap/index": "src/tiptap/index.ts",
  },
  tsconfig: "tsconfig.build.json",
  platform: "neutral",
  target: "es2023",
  dts: true,
  sourcemap: true,
  // A second Yjs on the same page does not recognize the documents of the first.
  deps: { onlyBundle: [] },
  plugins: [listBundled("client")],
  // The warning is about `"use client"`, which does reach the start of each file.
  checks: { moduleLevelDirective: false },
})
