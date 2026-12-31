import type pg from "pg"
import type { Tree, TreeNode } from "./tree.ts"

export class PgTree implements Tree {
  private readonly pool: pg.Pool

  constructor(pool: pg.Pool) {
    this.pool = pool
  }

  async list(workspace: string): Promise<TreeNode[]> {
    const { rows } = await this.pool.query<TreeNode>(
      "select id, parent, kind, name from nodes where workspace = $1",
      [workspace],
    )
    return rows
  }

  async add(
    workspace: string,
    { id, parent, kind, name }: TreeNode,
  ): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `insert into nodes (workspace, id, parent, kind, name)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [workspace, id, parent, kind, name],
    )
    return rowCount === 1
  }

  async rename(workspace: string, id: string, name: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "update nodes set name = $3 where workspace = $1 and id = $2",
      [workspace, id, name],
    )
    return rowCount === 1
  }
}
