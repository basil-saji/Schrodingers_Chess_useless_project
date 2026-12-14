-- Versioned accountless protocol. Legacy rooms are not migrated.
create extension if not exists pg_cron;

create table public.fair_settings (
  singleton boolean primary key default true check (singleton),
  active_timeout interval not null default interval '60 minutes' check (active_timeout > interval '0'),
  retention interval not null default interval '7 days' check (retention > interval '0')
);
insert into public.fair_settings default values;
alter table public.fair_settings enable row level security;
revoke all on public.fair_settings from public, anon, authenticated;

create table public.fair_rooms (
  id uuid primary key default gen_random_uuid(),
  code text unique check (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$'),
  topic uuid not null unique default gen_random_uuid(),
  white_hash text not null unique,
  black_hash text unique,
  board jsonb not null,
  version integer not null default 0 check (version >= 0),
  status text not null default 'waiting' check (status in ('waiting','active','finished','abandoned','expired')),
  winner text check (winner in ('white','black')),
  reason text,
  deadline timestamptz not null default now() + interval '15 minutes',
  check (status <> 'active' or black_hash is not null)
);
create index fair_rooms_deadline on public.fair_rooms (deadline);

create table public.fair_receipts (
  room uuid references public.fair_rooms on delete cascade,
  request_id uuid,
  seat text not null check (seat in ('white','black')),
  version integer not null,
  intent jsonb not null,
  primary key (room, request_id),
  unique (room, version)
);

create table public.fair_rate (
  scope text,
  bucket timestamptz,
  hits integer not null,
  primary key (scope, bucket)
);
create index fair_rate_bucket on public.fair_rate (bucket);

alter table public.fair_rooms enable row level security;
alter table public.fair_receipts enable row level security;
alter table public.fair_rate enable row level security;
revoke all on public.fair_rooms, public.fair_receipts, public.fair_rate from anon, authenticated, public;
grant select on public.fair_rooms, public.fair_receipts to service_role;

-- Close browser access to the retired protocol as well.
do $$
begin
  if to_regclass('public.multiplayer_games') is not null then
    execute 'alter table public.multiplayer_games enable row level security';
    execute 'revoke all on public.multiplayer_games from anon, authenticated, public';
  end if;
  if to_regclass('public.multiplayer_players') is not null then
    execute 'alter table public.multiplayer_players enable row level security';
    execute 'revoke all on public.multiplayer_players from anon, authenticated, public';
  end if;
end;
$$;

create function public.fair_limit(p_scope text, p_limit integer) returns boolean
language sql security definer set search_path = '' as $$
  with hit as (
    insert into public.fair_rate as r (scope, bucket, hits)
    values (p_scope, date_trunc('minute', now()), 1)
    on conflict (scope, bucket) do update set hits = r.hits + 1 where r.hits < p_limit
    returning 1
  )
  select exists(select 1 from hit);
$$;

create function public.fair_create(p_code text, p_hash text, p_board jsonb)
returns public.fair_rooms language plpgsql security definer set search_path = '' as $$
declare room public.fair_rooms;
begin
  insert into public.fair_rooms (code, white_hash, board)
    values (p_code, p_hash, p_board) on conflict do nothing returning * into room;
  if not found then
    select * into room from public.fair_rooms where white_hash = p_hash;
  end if;
  return room;
end;
$$;

create function public.fair_join(p_code text, p_hash text)
returns public.fair_rooms language plpgsql security definer set search_path = '' as $$
declare room public.fair_rooms;
begin
  update public.fair_rooms set black_hash = p_hash, status = 'active', version = version + 1,
    deadline = now() + (select active_timeout from public.fair_settings)
  where code = p_code and status = 'waiting' and deadline > now()
  returning * into room;
  if not found then
    select * into room from public.fair_rooms where black_hash = p_hash;
  end if;
  return room;
end;
$$;

create function public.fair_expire(p_id uuid default null) returns void
language sql security definer set search_path = '' as $$
  update public.fair_rooms set status = case when status = 'waiting' then 'expired' else 'abandoned' end,
    reason = case when status = 'waiting' then 'Room expired' else 'Inactivity timeout' end,
    code = null, version = version + 1, deadline = now() + (select retention from public.fair_settings)
  where (p_id is null or id = p_id) and status in ('waiting','active') and deadline <= now();
$$;

create function public.fair_commit(p_id uuid, p_hash text, p_request uuid, p_version integer,
  p_intent jsonb, p_board jsonb, p_winner text, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  room public.fair_rooms;
  receipt public.fair_receipts;
  seat text;
  resign boolean := p_intent = '{"action":"resign"}'::jsonb;
begin
  select * into room from public.fair_rooms where id = p_id for update;
  seat := case when room.white_hash = p_hash then 'white' when room.black_hash = p_hash then 'black' end;
  if seat is null then return 'unauthorized'; end if;

  select * into receipt from public.fair_receipts where fair_receipts.room = p_id and request_id = p_request;
  if found then
    if receipt.seat = seat and receipt.intent = p_intent and receipt.version = p_version + 1 then
      return 'ok';
    end if;
    return 'conflict';
  end if;

  if room.version <> p_version or room.deadline <= now()
    or (room.status <> 'active' and not (resign and room.status = 'waiting'))
    or (not resign and (p_board is null or room.board->>'turn' <> seat)) then
    return 'conflict';
  end if;
  update public.fair_rooms set board = coalesce(p_board, room.board), version = room.version + 1,
    status = case when resign and room.status = 'waiting' then 'abandoned'
                  when resign or p_board->>'status' = 'over' then 'finished' else 'active' end,
    winner = case when resign and room.status = 'active' then
                    case when seat = 'white' then 'black' else 'white' end else p_winner end,
    reason = case when resign then case when room.status = 'waiting' then 'Room closed' else 'Resignation' end else p_reason end,
    code = case when resign and room.status = 'waiting' then null else room.code end,
    deadline = now() + case when resign or p_board->>'status' = 'over' then (select retention from public.fair_settings) else (select active_timeout from public.fair_settings) end
    where id = p_id;
  insert into public.fair_receipts values (p_id, p_request, seat, p_version + 1, p_intent);
  return 'ok';
end;
$$;

create function public.fair_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- WAL publishes this only after commit. Never include a row or credentials.
  perform realtime.send(jsonb_build_object('version', new.version), 'version', 'fair:' || new.topic, false);
  return null;
exception when others then
  -- Notification is advisory and must not roll back an accepted move.
  return null;
end;
$$;
create trigger fair_version after update of version on public.fair_rooms
for each row when (new.version > old.version) execute function public.fair_notify();

create function public.fair_cleanup() returns void
language sql security definer set search_path = '' as $$
  select public.fair_expire();
  delete from public.fair_rooms where status in ('finished','expired','abandoned') and deadline <= now();
  delete from public.fair_rate where bucket < now() - interval '10 minutes';
$$;

revoke execute on function public.fair_limit(text, integer), public.fair_create(text, text, jsonb),
  public.fair_join(text, text), public.fair_expire(uuid),
  public.fair_commit(uuid, text, uuid, integer, jsonb, jsonb, text, text),
  public.fair_cleanup(), public.fair_notify() from public, anon, authenticated;
grant execute on function public.fair_limit(text, integer), public.fair_create(text, text, jsonb),
  public.fair_join(text, text), public.fair_expire(uuid),
  public.fair_commit(uuid, text, uuid, integer, jsonb, jsonb, text, text) to service_role;

select cron.schedule('fair-room-maintenance', '*/5 * * * *', 'select public.fair_cleanup()');
