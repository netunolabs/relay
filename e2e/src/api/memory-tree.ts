import type { Tree, TreeNode } from "./tree.ts"

export class MemoryTree implements Tree {
  private readonly nodes = new Map<string, Map<string, TreeNode>>()

  async list(workspace: string): Promise<TreeNode[]> {
    return [...this.of(workspace).values()]
  }

  async add(workspace: string, node: TreeNode): Promise<boolean> {
    const nodes = this.of(workspace)
    if (nodes.has(node.id)) return false
    this.nodes.set(workspace, nodes.set(node.id, node))
    return true
  }

  async rename(workspace: string, id: string, name: string): Promise<boolean> {
    const nodes = this.of(workspace)
    const node = nodes.get(id)
    if (node) nodes.set(id, { ...node, name })
    return !!node
  }

  private of(workspace: string): Map<string, TreeNode> {
    return this.nodes.get(workspace) ?? new Map()
  }
}
