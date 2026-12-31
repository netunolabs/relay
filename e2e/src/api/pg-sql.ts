import { DOC } from "@netunolabs/relay-server"

const IN_BLOCK = "room = $1 and block = $2"
/** The time of the database, in ms. `now()` would give the start of the transaction. */
export const NOW = "floor(extract(epoch from clock_timestamp()) * 1000)::bigint"

// The `encode` of Postgres breaks the line every 76 characters.
const BASE64 = `translate(encode(data, 'base64'), E'\\n', '')`

/** A whole block, with every entry. Only a test reads this much. */
export const WHOLE = `
  select coalesce(b.last, 0) as last, s.upto, s.editor, s.data, s.text,
    (select coalesce(json_agg(json_build_object('seq', seq, 'kind', kind,
        'actor', actor, 'by', by, 'at', at, 'binds', binds, 'data', ${BASE64})
        order by seq), '[]')
      from realtime_entries where ${IN_BLOCK}) as entries,
    (select coalesce(json_agg(json_build_array(client, actor)
        order by client), '[]')
      from realtime_clients where ${IN_BLOCK}) as clients,
    (select coalesce(json_agg(json_build_object('upto', upto, 'data', ${BASE64},
        'editor', editor, 'text', text, 'at', at) order by upto), '[]')
      from realtime_versions where room = $1 and $2 = '${DOC}') as versions
  from (select $1::text as room, $2::text as block) asked
  left join realtime_blocks b using (room, block)
  left join realtime_snapshots s on s.room = asked.room and asked.block = '${DOC}'`

// One pass over the table: counting room by room would read each of its pages many times.
export const TOTALS = `
  select room, block, last, coalesce(rows, 0) as rows
  from realtime_blocks left join (
    select room, block, count(*)::integer as rows
    from realtime_entries group by room, block
  ) counted using (room, block)
  where starts_with(room, $1) and erased_at is null`

export const WIPE = `
  truncate realtime_rooms, realtime_blocks, realtime_entries, realtime_clients, realtime_agents,
    realtime_snapshots, realtime_versions, turns`
