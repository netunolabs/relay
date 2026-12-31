import * as React from "react"

import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import type { DocNode, DocView } from "../api/protocol.ts"
import { Pre } from "../parts/body.tsx"
import { formatBytes, formatCount, formatMany } from "../parts/format.ts"
import { Section } from "../parts/notes.tsx"

const attrsOf = (attrs: Record<string, unknown>): string =>
  Object.entries(attrs)
    .map(([name, v]) => ` ${name}=${JSON.stringify(v)}`)
    .join("")

/** `bold`, or `link href="…"` when the mark has attributes. */
const markOf = ([name, v]: [string, unknown]): string =>
  typeof v === "object" && v !== null ? name + attrsOf({ ...v }) : name

const Mark = ({ children }: { children: React.ReactNode }) => (
  <span className="text-faint-foreground">{children}</span>
)

/** The key is the position: Yjs does not name a node, and each read brings the whole tree. */
function Nodes({ nodes }: { nodes: readonly DocNode[] }) {
  return nodes.map((node, i) => {
    if ("text" in node) {
      const marks = Object.entries(node.marks).map(markOf)
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: there is no other key.
        <div key={i} className="[overflow-wrap:anywhere] whitespace-pre-wrap">
          <span className="text-status-success-text">
            {JSON.stringify(node.text)}
          </span>
          {marks.length > 0 && <Mark> {marks.join(", ")}</Mark>}
        </div>
      )
    }
    const { tag, attrs, children } = node
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: there is no other key.
      <div key={i}>
        <Mark>{"<"}</Mark>
        {tag}
        <span className="text-status-info-text">{attrsOf(attrs)}</span>
        <Mark>{children.length ? ">" : " />"}</Mark>
        {children.length > 0 && (
          <div className="ml-[0.4ch] border-l pl-[1.6ch]">
            <Nodes nodes={children} />
          </div>
        )}
      </div>
    )
  })
}

type As = "text" | "nodes"

/** The doc of the room, field by field. */
export function Doc({ doc }: { doc: DocView }) {
  const [as, setAs] = React.useState<As>("text")
  const { fields, seq, bytes } = doc
  return (
    <>
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[11px] text-faint-foreground tabular-nums">
          {formatMany(fields.length, "field", "fields")}, up to entry{" "}
          {formatCount(seq)}, {formatBytes(bytes)} in Yjs
        </p>
        <SegmentedControl<As>
          size="compact"
          aria-label="Show as"
          value={as}
          onValueChange={(next) => next && setAs(next)}
        >
          <SegmentedControlItem value="text" className="text-xs">
            Text
          </SegmentedControlItem>
          <SegmentedControlItem value="nodes" className="text-xs">
            Nodes
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
      {!fields.length ? (
        <p className="text-xs text-faint-foreground">
          The doc is empty: no field has text.
        </p>
      ) : (
        as === "text" && (
          <p className="text-[11px] text-faint-foreground">
            This is the plain text that goes to whoever keeps the room. Mentions
            and formatting are in Nodes.
          </p>
        )
      )}
      {fields.map(({ field, text, nodes }) => (
        <Section
          key={field}
          title={<span className="font-mono">{field}</span>}
          aside={
            <span className="text-[11px] text-faint-foreground tabular-nums">
              {formatMany(text.length, "character", "characters")}
            </span>
          }
        >
          {as === "text" ? (
            <Pre>{text}</Pre>
          ) : (
            <div className="max-h-[60vh] overflow-auto rounded-lg border bg-surface-recessed p-3 font-mono text-[11px] leading-[18px] [scrollbar-width:thin]">
              <Nodes nodes={nodes} />
            </div>
          )}
        </Section>
      ))}
    </>
  )
}
