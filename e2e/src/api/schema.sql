-- Two machines start together, and `if not exists` alone does not survive the race.
select pg_advisory_xact_lock(7857);

create table if not exists sessions (
  id text primary key,
  person text not null,
  name text not null
);

create table if not exists levels (
  who text not null,
  room text not null,
  level text check (level in ('read', 'write')),
  primary key (who, room)
);

create table if not exists entered (
  session text not null,
  room text not null,
  primary key (session, room)
);

create table if not exists turns (
  id text primary key
);

create table if not exists nodes (
  workspace text not null,
  id text not null,
  parent text,
  kind text not null check (kind in ('folder', 'page')),
  name text not null,
  primary key (workspace, id)
);
