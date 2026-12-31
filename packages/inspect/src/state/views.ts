import type { Panel } from "../api/protocol.ts"
import { RELAY_VIEWS, ROOM_VIEWS, useAddress, type View } from "./address.ts"
import { useLive } from "./react.ts"

/** The views that the source can fill: each view has the name of its panel. */
export const viewsIn = <V extends View>(
  views: readonly V[],
  panels: readonly Panel[],
): V[] => views.filter((view) => panels.includes(view))

const NONE: readonly Panel[] = []

/** The known views and the open one: the one in the URL or, if the source does not have it, the first. */
function useViews<V extends View>(views: readonly V[]) {
  const { place } = useAddress()
  const panels = useLive(({ status }) => status?.panels ?? NONE)
  const known = viewsIn(views, panels)
  const view = known.find((it) => it === place.view) ?? known[0] ?? null
  return { known, view }
}

export const useRoomViews = () => useViews(ROOM_VIEWS)
export const useRelayViews = () => useViews(RELAY_VIEWS)
