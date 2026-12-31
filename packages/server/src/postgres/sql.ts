import { DOC } from "@netunolabs/relay-contract"

// Postgres `encode` breaks the line every 76 characters.
const BASE64 = `translate(encode(data, 'base64'), E'\\n', '')`
const ROW = `seq, kind, actor, by, at, binds, ${BASE64} as data`
const IN_BLOCK = "room = $1 and block = $2"
/** The time of the database, in ms. `now()` would give the start of the transaction. */
const NOW = "floor(extract(epoch from clock_timestamp()) * 1000)::bigint"

// JSON goes as text: each driver converts a `json` parameter in its own way.
const jsonIn = (param: string) => `${param}::text::json`

// Moves only if the block is still at `last`: two equal batches at once do not both get in.
export const APPEND = `
  with batch as materialized (
    select * from json_to_recordset(${jsonIn("$5")}) as (
      seq integer, kind text, actor text, by text, at bigint, binds bigint[],
      data text, message_id text
    )
  ), moved as (
    update realtime_blocks set last = $4
    where ${IN_BLOCK} and last = $3 and erased_at is null
    returning last
  ), stored as (
    insert into realtime_entries
      (room, block, seq, kind, actor, by, at, binds, data, message_id)
    select $1, $2, seq, kind, actor, by, at, binds, decode(data, 'base64'),
      message_id
    from batch where exists (select from moved)
  ), owners as (
    insert into realtime_clients (room, block, client, actor)
    select $1, $2, client, actor from batch, unnest(binds) as client
    where exists (select from moved) order by seq
    on conflict do nothing
  )
  select last from moved`

// First the room, then the block: a delete follows the same order, and one waits for the other.
export const LOCK = `
  with held as (
    insert into realtime_rooms as r (room) values ($1)
    on conflict (room) do update set erased_at = r.erased_at
    returning erased_at
  ), own as (
    insert into realtime_blocks as b (room, block, last)
    select $1, $2, 0 from held where erased_at is null
    on conflict (room, block) do update set last = b.last
    returning last, erased_at
  )
  select held.erased_at::float8 as room_at, own.erased_at::float8 as block_at,
    own.last
  from held left join own on true`

export const REPEATED = `
  select seq, at::float8 as at, actor from realtime_entries
  where ${IN_BLOCK} and seq between $3 and $4`

export const KEEP = `
  with saved as (
    insert into realtime_snapshots as s (room, upto, editor, data, text)
    values ($1, $2, $3, decode($4, 'base64'), ${jsonIn("$5")})
    on conflict (room) do update set upto = excluded.upto,
      editor = excluded.editor, data = excluded.data, text = excluded.text
    where excluded.upto > s.upto
  )
  insert into realtime_versions (room, upto, editor, data, text, at)
  select $1, $2, $3, decode($4, 'base64'), ${jsonIn("$5")}, coalesce(
    (select at from realtime_entries
      where room = $1 and block = '${DOC}' and seq = $2),
    ${NOW}
  )
  where $6::boolean on conflict do nothing`

const CLIENTS = `
  select coalesce(json_agg(json_build_array(client, actor) order by client), '[]')
  from realtime_clients where ${IN_BLOCK}`

// The base64 is left for after the `limit`: inside it, every row would pay for it.
const listOf = (rows: string) => `
  select coalesce(json_agg(e order by seq), '[]')
  from (select ${ROW} from (${rows}) picked) e`

const ASKED = `
  from (select $1::text as room, $2::text as block) asked
  left join realtime_rooms r using (room)
  left join realtime_blocks b using (room, block)`

// What was never used comes back empty, and what was deleted does not come back.
const ALIVE = "where r.erased_at is null and b.erased_at is null"

// Each state comes from a single query: a sync between two would leave `last` out of step with the entries.
export const DOC_STATE = `
  select coalesce(b.last, 0) as last, s.upto, s.editor, s.data,
    (${listOf(`select * from realtime_entries
      where ${IN_BLOCK} and seq > coalesce(s.upto, 0)`)}) as entries,
    (${CLIENTS}) as clients
  ${ASKED}
  left join realtime_snapshots s on s.room = asked.room ${ALIVE}`

export const CONVERSATION_STATE = `
  with newest as (
    select * from realtime_entries where ${IN_BLOCK} order by seq desc limit $3
  ), summed as (
    select *, sum((octet_length(data) + 2) / 3 * 4) over (order by seq desc)
      as chars
    from newest
  ), recent as (
    select * from summed
    where chars <= $4 or seq = (select max(seq) from newest)
  )
  select coalesce(b.last, 0) as last,
    (${listOf("select * from recent")}) as entries,
    (${CLIENTS}) as clients,
    (select coalesce(json_agg(
        json_build_array(message_id, seq, actor) order by seq), '[]')
      from (select message_id, seq, actor from realtime_entries
        where ${IN_BLOCK} and message_id is not null and at >= $5
          and seq < (select min(seq) from recent)
        order by seq desc limit $6) repeatable) as ids,
    coalesce((select agents from realtime_agents where ${IN_BLOCK}), '[]')
      as agents
  ${ASKED} ${ALIVE}`

export const MESSAGES = `
  select (${listOf(`select * from realtime_entries
    where ${IN_BLOCK} and message_id is not null and seq < $3
    order by seq desc limit $4`)}) as entries`

export const SET_AGENTS = `
  insert into realtime_agents (room, block, agents)
  values ($1, $2, ${jsonIn("$3")})
  on conflict (room, block) do update set agents = excluded.agents`

export const ERASED_AT = `
  select coalesce(r.erased_at, b.erased_at)::float8 as at ${ASKED}`

// When it is deleted again, the first time counts.
const ERASE_ROOM = `
  insert into realtime_rooms as r (room, erased_at) values ($1, ${NOW})
  on conflict (room) do update
    set erased_at = coalesce(r.erased_at, excluded.erased_at)`

const ERASE_BLOCK = `
  insert into realtime_blocks as b (room, block, last, erased_at)
  values ($1, $2, 0, ${NOW})
  on conflict (room, block) do update
    set last = 0, erased_at = coalesce(b.erased_at, excluded.erased_at)`

const OF_BLOCK = ["realtime_entries", "realtime_clients", "realtime_agents"]
const DOC_ONLY = ["realtime_snapshots", "realtime_versions"]

const ofRoom = (table: string) => `delete from ${table} where room = $1`

/** In this order. The blocks first: it waits for whoever is still saving, whose entries only then show. */
export const ERASING_ROOM = [
  ERASE_ROOM,
  ...["realtime_blocks", ...OF_BLOCK, ...DOC_ONLY].map(ofRoom),
]

export const ERASING_BLOCK = [
  ERASE_BLOCK,
  ...OF_BLOCK.map((table) => `delete from ${table} where ${IN_BLOCK}`),
]

/** What goes away with the doc, besides the block. */
export const ERASING_DOC = DOC_ONLY.map(ofRoom)
