import { JsonView } from "@/components/ui/app/json-view"
import type { Body } from "../api/protocol.ts"
import { formatBytes } from "./format.ts"
import { Section } from "./notes.tsx"

/** Above this, the JSON tree has too many rows to build: it goes as text. */
const MAX_TREE_CHARS = 24_000

export function Pre({ children }: { children: string }) {
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg border bg-surface-recessed p-3 font-mono text-[11px] leading-[18px] [overflow-wrap:anywhere] whitespace-pre-wrap [scrollbar-width:thin]">
      {children}
    </pre>
  )
}

export function Json({ value, label }: { value: unknown; label: string }) {
  const text = JSON.stringify(value, null, 2) ?? String(value)
  if (text.length > MAX_TREE_CHARS) return <Pre>{text}</Pre>
  return (
    <JsonView
      value={value}
      label={label}
      rootLabel={label}
      collapsedDepth={5}
      copyLabel="Copy the JSON"
      copiedLabel="Copied"
    />
  )
}

/** Turns `0a1b2c` into lines of sixteen bytes. */
const hexLines = (hex: string): string =>
  (hex.match(/.{1,32}/g) ?? [])
    .map((line) => (line.match(/../g) ?? []).join(" "))
    .join("\n")

const Quiet = ({ children }: { children: string }) => (
  <p className="text-xs text-faint-foreground">{children}</p>
)

function Content({ body, label }: { body: Body; label: string }) {
  const { content, bytes } = body
  if (content.is === "gone")
    return (
      <Quiet>
        No longer in memory, to make room for the newer ones. The row stays, its
        content does not.
      </Quiet>
    )
  if (!bytes) return <Quiet>Empty.</Quiet>
  if (content.is === "json") return <Json value={content.value} label={label} />
  return (
    <Pre>{content.is === "text" ? content.text : hexLines(content.hex)}</Pre>
  )
}

/** A whole body or its start, with the size. */
export function BodyView({ title, body }: { title: string; body: Body }) {
  return (
    <Section
      title={title}
      aside={
        <span className="text-[11px] text-faint-foreground tabular-nums">
          {formatBytes(body.bytes)}
          {!body.isWhole && body.content.is !== "gone" && ", only the start"}
        </span>
      }
    >
      <Content body={body} label={title} />
    </Section>
  )
}
