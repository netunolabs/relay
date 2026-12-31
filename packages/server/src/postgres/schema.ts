/** The same as `schema.sql`, to run from code: it goes in a single query, without parameters. */
export const schema = `-- Safe to run again. Two machines start together, and \`if not exists\` alone does not stop the race.
select pg_advisory_xact_lock(hashtext('realtime_schema'));

create table if not exists realtime_rooms (
  room text primary key,
  erased_at bigint
);

create table if not exists realtime_blocks (
  room text not null,
  block text not null,
  last integer not null,
  erased_at bigint,
  primary key (room, block)
);

create table if not exists realtime_entries (
  room text not null,
  block text not null,
  seq integer not null,
  kind text not null,
  actor text not null,
  by text,
  at bigint not null,
  binds bigint[],
  data bytea not null,
  message_id text,
  primary key (room, block, seq)
);

create table if not exists realtime_clients (
  room text not null,
  block text not null,
  client bigint not null,
  actor text not null,
  primary key (room, block, client)
);

create table if not exists realtime_agents (
  room text not null,
  block text not null,
  agents json not null,
  primary key (room, block)
);

create table if not exists realtime_snapshots (
  room text primary key,
  upto integer not null,
  editor integer not null,
  data bytea not null,
  text json not null
);

create table if not exists realtime_versions (
  room text not null,
  upto integer not null,
  editor integer not null,
  data bytea not null,
  text json not null,
  at bigint not null,
  primary key (room, upto)
);
`
