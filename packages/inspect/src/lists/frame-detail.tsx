import type { ReactNode } from "react"
import { api } from "../api/client.ts"
import type { DocFrameView, FrameDetail } from "../api/protocol.ts"
import { BodyView, Pre } from "../parts/body.tsx"
import {
  formatBytes,
  formatCount,
  formatFull,
  formatMany,
} from "../parts/format.ts"
import { Failed, Loading, Section } from "../parts/notes.tsx"
import { properties } from "../parts/properties.tsx"
import { isLost } from "../parts/quiet.ts"
import { RowNumber } from "../parts/row.tsx"
import { useAsk } from "../state/ask.ts"
import { Detail } from "../timeline/split.tsx"

const DOC_ABOUT: Record<DocFrameView["t"], string> = {
  open: "Asks for the doc, and says what this tab already has.",
  ask: "Says how far the room has saved. A writer answers with what is missing.",
  all: "Brings what was missing.",
  edit: "An edit of the doc.",
  saved:
    "The room saved the edits of this tab up to this number, and everything it received.",
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <table className="w-full text-left font-mono text-[11px] tabular-nums">
      <thead className="text-faint-foreground">
        <tr>
          {head.map((name) => (
            <th key={name} className="py-0.5 pr-3 font-sans font-normal">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  )
}

function Update({ update }: { update: NonNullable<DocFrameView["update"]> }) {
  const { text, structs, deleted } = update
  return (
    <>
      <Section title="What it writes">
        {text ? (
          <Pre>{text}</Pre>
        ) : (
          <p className="text-xs text-faint-foreground">No characters.</p>
        )}
      </Section>
      <Section
        title="What it brings from Yjs"
        aside={
          <span className="text-[11px] text-faint-foreground">
            {deleted ? `deletes ${formatCount(deleted)}` : "deletes nothing"}
          </span>
        }
      >
        <Table head={["clientID", "from number", "how many", "what it is"]}>
          {structs.map((it) => (
            <tr key={`${it.client}.${it.clock}`}>
              <td className="pr-3">{it.client}</td>
              <td className="pr-3">{it.clock}</td>
              <td className="pr-3">{it.length}</td>
              <td className="[overflow-wrap:anywhere]">{it.what}</td>
            </tr>
          ))}
        </Table>
      </Section>
    </>
  )
}

function DocFrameSection({ doc }: { doc: DocFrameView }) {
  const { t, n, editor, vector, update } = doc
  return (
    <>
      <p className="text-xs text-muted-foreground">{DOC_ABOUT[t]}</p>
      {properties([
        // Only the tab numbers its edits: in the ones the room passes on, the number is zero.
        ...(n ? [{ label: "Number", value: String(n), mono: true }] : []),
        ...(editor === undefined
          ? []
          : [{ label: "Editor version", value: String(editor), mono: true }]),
      ])}
      {vector && (
        <Section title="What it already has">
          {vector.length ? (
            <Table head={["clientID", "up to number"]}>
              {vector.map(({ client, clock }) => (
                <tr key={client}>
                  <td className="pr-3">{client}</td>
                  <td>{clock}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <p className="text-xs text-faint-foreground">Nothing yet.</p>
          )}
        </Section>
      )}
      {update && <Update update={update} />}
    </>
  )
}

function Opened({ frame }: { frame: FrameDetail }) {
  const { at, way, person, name, room, line, bytes, wire } = frame
  const { about, close, doc, flaw, body } = frame
  const isFrame = !isLost(frame)
  const who = name && person ? `${name} (${person})` : (person ?? "?")
  return (
    <>
      <p className="text-[13px] leading-5 [overflow-wrap:anywhere]">{about}</p>
      {flaw && (
        <p className="text-xs text-status-danger-text">
          Could not be read: {flaw}
        </p>
      )}
      {properties([
        ...(isFrame
          ? [
              {
                label: "Direction",
                value: way === "sent" ? "From tab to room" : "From room to tab",
              },
            ]
          : []),
        { label: "Person", value: who },
        { label: "Room", value: room ?? "?", mono: true },
        { label: "Tab", value: line, mono: true },
        { label: "Time", value: formatFull(at), mono: true },
        ...(isFrame
          ? [
              {
                label: "Size",
                value:
                  wire < bytes
                    ? `${formatBytes(bytes)}, ${formatBytes(wire)} on the network`
                    : formatMany(bytes, "byte", "bytes"),
              },
            ]
          : []),
        ...(close
          ? [
              {
                label: "Closed with",
                value: `${close.code} ${close.name ?? ""}`,
                mono: true,
              },
              { label: "Reason", value: close.reason || "none" },
            ]
          : []),
      ])}
      {doc && <DocFrameSection doc={doc} />}
      {isFrame && <BodyView title={doc ? "Bytes" : "Content"} body={body} />}
    </>
  )
}

export function FrameDetailView({
  n,
  onClose,
}: {
  n: number
  onClose: () => void
}) {
  const asked = useAsk(`frame ${n}`, (signal) => api.frame(n, signal))
  const { data, error } = asked
  return (
    <Detail
      title={data?.type ?? "Frame"}
      note={<RowNumber n={n} />}
      onClose={onClose}
    >
      {data ? (
        <Opened key={n} frame={data} />
      ) : error ? (
        <Failed error={error} onRetry={asked.again} />
      ) : (
        <Loading />
      )}
    </Detail>
  )
}
