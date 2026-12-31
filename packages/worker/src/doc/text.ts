import * as Y from "yjs"

// Postgres does not store the null character.
const clean = (text: string) => text.replace(/[^\P{Cc}\t\n\r]/gu, "")

function textOf({ _start }: Y.XmlText): string {
  let text = ""
  for (let item = _start; item; item = item.right)
    if (!item.deleted && item.content instanceof Y.ContentString)
      text += item.content.str
  return text
}

/** The plain text, one block per line. Blocks without text are left out. */
export function plainText(root: Y.XmlFragment): string {
  const lines: string[] = []
  const read = (block: Y.XmlFragment) => {
    let line = ""
    const flush = () => {
      if (line) lines.push(line)
      line = ""
    }
    for (const node of block.toArray()) {
      if (node instanceof Y.XmlText) line += textOf(node)
      else if (node instanceof Y.XmlElement) {
        flush()
        read(node)
      }
    }
    flush()
  }
  read(root)
  return clean(lines.join("\n"))
}
