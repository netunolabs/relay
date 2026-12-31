export interface TreeNode {
  id: string
  /** The folder it is in. Null at the root. */
  parent: string | null
  kind: "folder" | "page"
  name: string
}

/** The folders and pages of each workspace. The relay does not know it exists. */
export interface Tree {
  list(workspace: string): Promise<TreeNode[]>
  /** False if this id is taken. */
  add(workspace: string, node: TreeNode): Promise<boolean>
  /** False if this id does not exist. */
  rename(workspace: string, id: string, name: string): Promise<boolean>
}

/** The room that every screen of the workspace keeps open. */
export const workspaceRoom = (workspace: string) => `ws:${workspace}`

export const pageRoom = (workspace: string, page: string) =>
  `wiki:${workspace}:${page}`
