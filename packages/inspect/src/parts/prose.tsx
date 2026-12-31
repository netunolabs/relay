/** A sentence, with what is between backticks shown as code. */
export function Prose({ children }: { children: string }) {
  return children.split("`").map((part, i) =>
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a sentence keep their order.
      <code key={i} className="font-mono">
        {part}
      </code>
    ) : (
      part
    ),
  )
}
