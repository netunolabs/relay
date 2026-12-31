import type { RoomRow } from "../api/protocol.ts"

/** Rooms with people first, then by name, so that the list does not jump. The ones with no known name go last. */
export function roomsShown(
  rooms: readonly RoomRow[],
  search: string,
): RoomRow[] {
  const sought = search.trim().toLowerCase()
  return rooms
    .filter(({ room }) => room.toLowerCase().includes(sought))
    .sort(
      (a, b) =>
        Number(b.connections > 0) - Number(a.connections > 0) ||
        Number(!a.room) - Number(!b.room) ||
        a.room.localeCompare(b.room),
    )
}
