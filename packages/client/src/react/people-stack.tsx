import type { ReactNode } from "react"
import type { AppPerson } from "../app-types.ts"

export interface PeopleStackProps {
  people: readonly AppPerson[]
  /** The name of the list, for whoever uses a screen reader. */
  label: string
  /** How many show before the rest becomes a number. */
  max?: number
  /** Default: the initials. */
  renderPerson?: (person: AppPerson) => ReactNode
  renderMore?: (count: number) => ReactNode
  className?: string
}

function initialsOf({ name }: AppPerson): string {
  const words = name.trim().split(/\s+/)
  const ends = words.length > 1 ? [words.at(0), words.at(-1)] : words
  return ends
    .map((w) => [...(w ?? "")][0] ?? "")
    .join("")
    .toLocaleUpperCase()
}

/** A row of people, with no style or text of its own. */
export function PeopleStack({
  people,
  label,
  max = 4,
  renderPerson = initialsOf,
  renderMore = (count) => `+${count}`,
  className,
}: PeopleStackProps) {
  const more = people.length - max
  return (
    <ul aria-label={label} data-relay="people" className={className}>
      {people.slice(0, max).map((person) => (
        <li key={person.id} title={person.name}>
          {renderPerson(person)}
        </li>
      ))}
      {more > 0 && <li data-relay="more">{renderMore(more)}</li>}
    </ul>
  )
}
