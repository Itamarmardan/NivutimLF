
create table if not exists setups (
  id text primary key, name text not null, w int not null, h int not null,
  m_per_px double precision not null, north_offset double precision not null default 0,
  radius double precision not null default 50, points jsonb not null, geo jsonb,
  image bytea, image_type text, created_at timestamptz not null default now());
create table if not exists exercises (
  id text primary key, title text not null, code text not null unique,
  setup_id text not null references setups(id), status text not null default 'open',
  created_at timestamptz not null default now());
create table if not exists runs (
  id text primary key, exercise_id text not null references exercises(id) on delete cascade,
  trainee_name text not null, team text not null default '', unit text not null,
  seq jsonb not null, blocks jsonb not null, n int not null, hits int not null,
  mean_err double precision not null, max_err double precision not null,
  returned boolean not null, closure double precision, closure_ok boolean,
  mean_err_cum double precision not null, hits_cum int not null,
  created_at timestamptz not null default now());
create index if not exists runs_exercise_idx on runs (exercise_id, created_at desc);
create table if not exists attempts (
  id bigserial primary key, kind text not null, ip text not null, at timestamptz not null default now());
create index if not exists attempts_idx on attempts (kind, ip, at);
