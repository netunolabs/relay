import type {} from "@netunolabs/relay-client"

// Apart from the tests: the declaration applies to the whole program.
declare module "@netunolabs/relay-client" {
  interface Register {
    presence: { cursor: Point | null; block?: string }
    event: { type: "wave" } | { type: "tree-changed"; id: string }
  }
}

/** An `interface`, not a `type`: it does not convert by itself to the wire JSON. */
export interface Point {
  x: number
  y: number
}
