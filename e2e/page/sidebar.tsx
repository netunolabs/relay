import {
  type AppPerson,
  PeopleStack,
  usePeople,
  useRoomStatus,
} from "@netunolabs/relay-client/react"
import { type MouseEvent, useState } from "react"
import type { TreeNode } from "../src/api/tree.ts"
import { Avatar } from "./avatar.tsx"
import { statusLabel } from "./labels.ts"
import type { TreeView } from "./use-tree.ts"
import { addressOf, type Place } from "./visit.ts"

interface BranchProps extends Place {
  nodes: readonly TreeNode[]
  people: readonly AppPerson[]
  parent: string | null
}

const byName = (a: TreeNode, b: TreeNode) => a.name.localeCompare(b.name)

/** Who is on a page, in any tab. */
const peopleIn = (people: readonly AppPerson[], page: string) =>
  people.filter((p) => p.connections.some((c) => c.presence.page === page))

function PageRow({
  node: { id, name },
  people,
  page,
  open,
}: Place & { node: TreeNode; people: readonly AppPerson[] }) {
  const here = peopleIn(people, id)
  const go = (e: MouseEvent) => {
    // With one of these keys, the person wants another tab.
    if (e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    open(id)
  }
  return (
    <>
      <a
        href={addressOf(id)}
        aria-current={id === page ? "page" : undefined}
        onClick={go}
      >
        {name}
      </a>
      {here.length > 0 && (
        <PeopleStack
          people={here}
          label={`In ${name}`}
          className="stack"
          renderPerson={(person) => <Avatar person={person} />}
        />
      )}
    </>
  )
}

function Branch({ parent, ...rest }: BranchProps) {
  const inside = rest.nodes.filter((n) => n.parent === parent).sort(byName)
  return (
    <ul className="branch">
      {inside.map((node) => (
        <li key={node.id}>
          {node.kind === "page" ? (
            <PageRow node={node} {...rest} />
          ) : (
            <>
              <span className="folder">{node.name}</span>
              <Branch parent={node.id} {...rest} />
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

function Naming({ tree, page }: { tree: TreeView; page: string }) {
  const [name, setName] = useState("")
  const [hasFailed, setFailed] = useState(false)
  const parent = tree.nodes.find((n) => n.id === page)?.parent ?? null
  const isEmpty = !name.trim()
  const run = async (change: Promise<void>) => {
    try {
      await change
      // Someone already typing the next name does not lose it.
      setName((now) => (now === name ? "" : now))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  const add = () =>
    tree.add({
      ...{ id: crypto.randomUUID(), parent },
      ...{ kind: "page", name: name.trim() },
    })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void run(add())
      }}
    >
      <input
        aria-label="Page name"
        placeholder="Page name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <button type="submit" disabled={isEmpty}>
        Create page
      </button>
      <button
        type="button"
        disabled={isEmpty}
        onClick={() => void run(tree.rename(page, name.trim()))}
      >
        Rename this one
      </button>
      {hasFailed && <p className="notice">Something went wrong. Try again.</p>}
    </form>
  )
}

/** The folders and the pages of the workspace, with who is on each one. */
export function Sidebar({ tree, page, open }: Place & { tree: TreeView }) {
  const status = useRoomStatus()
  const people = usePeople()
  return (
    <aside>
      <nav aria-label="Pages">
        <h2>Pages</h2>
        <p className="hint">
          <span role="status" aria-label="Workspace connection">
            {statusLabel(status)}
          </span>
        </p>
        <Branch parent={null} {...{ nodes: tree.nodes, people, page, open }} />
      </nav>
      {status.phase !== "readonly" && status.phase !== "closed" && (
        <Naming tree={tree} page={page} />
      )}
    </aside>
  )
}
