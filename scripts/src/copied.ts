import { readFileSync } from "node:fs"
import { join } from "node:path"
import { folderOf } from "./bundled.ts"

/** Code from another project that is written here: no bundler knows where it came from. */
export interface Copied {
  name: string
  license: string
  link: string
  /** What came from it, for whoever reads the notices. */
  about: string
  /** Where it is. A path that ends in `/` is a whole folder. */
  files: string[]
  text: string
}

const textIn = (file: string) => readFileSync(file, "utf8")
const saved = (file: string) =>
  textIn(join(import.meta.dirname, "../licenses", file))

const SPACE_UI = [
  "packages/inspect/space-ui.vite.ts",
  "packages/inspect/src/components/ui/",
  "packages/inspect/src/lib/part-class.ts",
  "packages/inspect/src/lib/space-ui.css",
]

export const COPIED: Copied[] = [
  {
    name: "space-ui",
    license: "MIT",
    link: "https://github.com/netunolabs/space-ui",
    about: "The components and the theme of the inspect screen.",
    files: SPACE_UI,
    text: saved("space-ui.txt"),
  },
  {
    name: "shadcn/ui",
    license: "MIT",
    link: "https://github.com/shadcn-ui/ui",
    about: "Some space-ui components adapt it.",
    files: SPACE_UI,
    text: saved("shadcn-ui.txt"),
  },
  {
    name: "Tiptap",
    license: "MIT",
    link: "https://github.com/ueberdosis/tiptap",
    about:
      "The Tiptap extension and the caret of other people adapt its collaboration extensions.",
    files: [
      "packages/client/src/tiptap/carets.ts",
      "packages/client/src/tiptap/extension.ts",
      "examples/react/src/style.css",
      "e2e/page/style.css",
    ],
    text: textIn(join(folderOf("@tiptap/core"), "LICENSE.md")),
  },
  {
    name: "cyrb53",
    license: "Public domain",
    link: "https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js",
    about: "Two short checksums use its rounds.",
    files: ["packages/contract/src/sum.ts", "packages/client/src/vault.ts"],
    text: "cyrb53 (c) 2018 bryc (github.com/bryc)\nLicense: Public domain (or MIT if needed). Attribution appreciated.",
  },
  {
    name: "mulberry32",
    license: "Public domain",
    link: "https://github.com/bryc/code/blob/master/jshash/PRNGs.md",
    about: "The tests draw their random numbers with it.",
    files: [
      "packages/client/tests/seeded.ts",
      "packages/worker/tests/doc-undo.test.ts",
      "packages/worker/tests/doc-wild.ts",
      "e2e/src/scenarios/story.ts",
    ],
    text: "mulberry32 was written in C in 2017 by Tommy Ettinger, who dedicated it to the public domain (CC0 1.0).\nThe JavaScript version comes from the page above, by bryc (github.com/bryc), which links to the original.\nLicense: Public domain.",
  },
]
