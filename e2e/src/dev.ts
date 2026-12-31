import type { TreeNode } from "./api/tree.ts"
import { modeNow } from "./mode.ts"
import { startLocalSite } from "./site.ts"

/** What the workspace that opens without `?space=` starts with. */
const NODES: TreeNode[] = [
  { id: "dev", parent: null, kind: "page", name: "Home" },
  { id: "projects", parent: null, kind: "folder", name: "Projects" },
  { id: "agenda", parent: "projects", kind: "page", name: "Weekly agenda" },
  { id: "ideas", parent: "projects", kind: "page", name: "Ideas" },
]

const port = Number(process.env.PORT ?? 8790)
const mode = modeNow()
const { url, backstage } = await startLocalSite(port, { mode, log: "info" })
for (const node of NODES) await backstage.tree.add("dev", node)
process.stdout.write(
  `\nThe test page: ${url}, in ${mode} mode\nThe reference API: ${backstage.url}\n\n`,
)
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => process.exit(0))
