import { IconPlugConnectedX, IconRefresh } from "@tabler/icons-react"

import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Command } from "../parts/command.tsx"
import { useSession } from "../state/react.ts"

/** The screen opened, and nothing ever answered. */
export function NoStart() {
  const session = useSession()
  return (
    <EmptyState
      role="alert"
      icon={<IconPlugConnectedX stroke={1.5} />}
      title="No relay is running here"
      description="Start the relay in the folder of your app. This screen connects on its own as soon as it answers."
      className="max-w-md"
    >
      <Command>npx @netunolabs/relay start</Command>
      <Button variant="outline" size="sm" onClick={() => session.retry()}>
        <IconRefresh />
        Try now
      </Button>
    </EmptyState>
  )
}

const CODE = `import { devTicket } from "@netunolabs/relay-client"
import { RelayProvider, RelayRoom } from "@netunolabs/relay-client/react"

const ticket = devTicket("$URL")

<RelayProvider ticket={ticket}>
  <RelayRoom id="my-room">…</RelayRoom>
</RelayProvider>`

/** The relay is live, and nobody entered a room yet. */
export function FirstRoom({ url }: { url: string }) {
  return (
    <div className="m-auto flex w-full max-w-2xl flex-col gap-3 p-6 text-sm">
      <h2 className="font-medium">Nobody has entered yet</h2>
      <p className="text-pretty text-muted-foreground">
        The relay is live, and it has no rooms yet. Put this in your app and
        open the page: the room shows up on the left, and the frames show up
        here.
      </p>
      <Command>{CODE.replace("$URL", () => url)}</Command>
      <p className="text-pretty text-muted-foreground">
        No app at hand? Start with the example: the{" "}
        <code className="font-mono text-xs">examples/react</code> folder, in the
        repository of the relay. It opens a room with a doc and a conversation.
      </p>
    </div>
  )
}
