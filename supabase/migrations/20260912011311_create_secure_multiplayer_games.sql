create extension if not exists pgcrypto;

create table public.multiplayer_games (
  id uuid primary key default gen_random_uuid(),
  join_code text not null unique check (join_code ~ '^[A-Z2-9]{5}$'),
  status text not null default 'waiting' check (status in ('waiting', 'active', 'finished', 'abandoned')),
  public_state jsonb not null default '{}'::jsonb,
  authoritative_state jsonb not null default '{}'::jsonb,
  state_version bigint not null default 0,
  turn text not null default 'white' check (turn in ('white', 'black')),
  winner text check (winner in ('white', 'black') or winner is null),
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.multiplayer_players (
  game_id uuid not null references public.multiplayer_games(id) on delete cascade,
  side text not null check (side in ('white', 'black')),
  token_hash text not null,
  connected boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (game_id, side),
  unique (game_id, token_hash)
);

create index multiplayer_games_join_code_idx on public.multiplayer_games(join_code);
create index multiplayer_players_token_hash_idx on public.multiplayer_players(token_hash);

alter table public.multiplayer_games enable row level security;
alter table public.multiplayer_players enable row level security;

revoke all on table public.multiplayer_games from anon, authenticated;
revoke all on table public.multiplayer_players from anon, authenticated;

grant select (id, join_code, status, public_state, state_version, turn, winner, reason, created_at, updated_at)
  on table public.multiplayer_games to anon, authenticated;

create policy multiplayer_games_public_read
  on public.multiplayer_games
  for select
  to anon, authenticated
  using (true);

alter publication supabase_realtime add table public.multiplayer_games;;
