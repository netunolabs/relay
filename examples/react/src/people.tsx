import { colorOf } from "@netunolabs/relay-client"

/**
 * From `user:Ariel-x1y2z3` to `Ariel`. A message only brings the id of who wrote it: in your app,
 * look the name up in your own data.
 */
export function nameOf(id: string): string {
  const [name = id] = id.slice(id.indexOf(":") + 1).split("-")
  return name
}

type AvatarProps = { id: string; name?: string }

export function Avatar({ id, name = nameOf(id) }: AvatarProps) {
  return (
    <span
      className="avatar"
      data-agent={id.startsWith("agent:")}
      style={{ background: colorOf(id) }}
    >
      {name.charAt(0)}
    </span>
  )
}
