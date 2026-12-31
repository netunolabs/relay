/** Where a room can be created. It is a hint: Cloudflare picks the closest place. */
export const LOCATION_HINTS = [
  ...(["wnam", "enam", "sam", "weur", "eeur"] as const),
  ...(["apac", "apac-ne", "apac-se", "oc", "afr", "me"] as const),
] as const

/**
 * Where a room can run and keep its data. It is a guarantee, and it changes the id of every
 * room.
 */
export const JURISDICTIONS = ["eu", "us", "fedramp"] as const

export type LocationHint = (typeof LOCATION_HINTS)[number]
export type Jurisdiction = (typeof JURISDICTIONS)[number]
