alter table public.fair_rooms add column draw_offer text check (draw_offer in ('white','black'));
alter table public.fair_receipts add column recorded_move jsonb;

create function public.fair_read(p_id uuid, p_hash text, p_since integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when r.version = p_since and (r.status not in ('waiting','active') or r.deadline > now())
    then jsonb_build_object('unchanged', true, 'version', r.version)
    else (to_jsonb(r) - 'white_hash' - 'black_hash') || jsonb_build_object(
      'side', case when r.white_hash = p_hash then 'white' else 'black' end,
      'moves', coalesce((select jsonb_agg(m.recorded_move order by m.version)
          from public.fair_receipts m where m.room = r.id and m.version > coalesce(p_since, -1)
          and m.recorded_move is not null), '[]'::jsonb))
    end
  from public.fair_rooms r where r.id = p_id and p_hash in (r.white_hash, r.black_hash);
$$;

create function public.fair_commit_v2(p_id uuid, p_hash text, p_request uuid, p_version integer,
  p_intent jsonb, p_board jsonb, p_winner text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  room public.fair_rooms;
  receipt public.fair_receipts;
  seat text;
  action text := coalesce(p_intent->>'action', 'move');
  terminal boolean;
  closed boolean;
  played jsonb;
  committed_at timestamptz;
begin
  select * into room from public.fair_rooms where id = p_id for update;
  seat := case when room.white_hash = p_hash then 'white' when room.black_hash = p_hash then 'black' end;
  if seat is null then return '{"result":"unauthorized"}'; end if;
  select * into receipt from public.fair_receipts where fair_receipts.room = p_id and request_id = p_request;
  if found then
    if receipt.seat = seat and receipt.intent = p_intent and receipt.version = p_version + 1 then
      return '{"result":"retry"}';
    end if;
    return '{"result":"conflict"}';
  end if;

  closed := room.status = 'waiting' and action in ('close', 'resign');
  if room.version <> p_version or room.deadline <= now()
    or (room.status <> 'active' and not closed)
    or (action = 'close' and not closed)
    or action not in ('move','close','resign','draw-offer','draw-accept','draw-decline','draw-withdraw')
    or (action = 'move' and (p_board is null or room.board->>'turn' <> seat))
    or (action = 'draw-offer' and room.draw_offer is not null)
    or (action in ('draw-accept','draw-decline') and (room.draw_offer is null or room.draw_offer = seat))
    or (action = 'draw-withdraw' and room.draw_offer is distinct from seat) then
    return '{"result":"conflict"}';
  end if;

  terminal := action in ('close','resign','draw-accept') or coalesce(p_board->>'status' = 'over', false);
  played := case when action = 'move' then p_board->'lastMove' end;
  committed_at := clock_timestamp();
  update public.fair_rooms set board = coalesce(p_board, room.board), version = room.version + 1,
    status = case when closed then 'abandoned' when terminal then 'finished' else 'active' end,
    winner = case when action = 'resign' and not closed then
      case when seat = 'white' then 'black' else 'white' end else p_winner end,
    reason = case when closed then 'Room closed' when action = 'resign' then 'Resignation'
      when action = 'draw-accept' then 'Draw by agreement' else p_reason end,
    draw_offer = case when terminal or action in ('draw-decline','draw-withdraw') then null
      when action = 'draw-offer' then seat
      when action = 'move' and room.draw_offer <> seat then null else room.draw_offer end,
    code = case when closed then null else room.code end,
    deadline = case when terminal then now() + (select retention from public.fair_settings)
      when action = 'move' then now() + (select active_timeout from public.fair_settings)
      else room.deadline end
    where id = p_id returning * into room;
  insert into public.fair_receipts (room, request_id, seat, version, intent, recorded_move)
    values (p_id, p_request, seat, room.version, p_intent, played);
  return jsonb_build_object('id',room.id,'code',room.code,'topic',room.topic,'version',room.version,
       'status',room.status,'deadline',room.deadline,'winner',room.winner,'reason',room.reason,'draw_offer',room.draw_offer)
    || jsonb_build_object('result','ok','moves',case when played is null then '[]'::jsonb else jsonb_build_array(played) end,
       'committedAt', extract(epoch from committed_at) * 1000);
end;
$$;

-- Older Edge deployments keep working during rollout and record new plies.
create or replace function public.fair_commit(p_id uuid, p_hash text, p_request uuid, p_version integer,
  p_intent jsonb, p_board jsonb, p_winner text, p_reason text)
returns text language sql security definer set search_path = '' as $$
  select case r->>'result' when 'retry' then 'ok' else r->>'result' end
  from public.fair_commit_v2(p_id,p_hash,p_request,p_version,p_intent,p_board,p_winner,p_reason) r;
$$;

revoke execute on function public.fair_read(uuid,text,integer),
  public.fair_commit_v2(uuid,text,uuid,integer,jsonb,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.fair_read(uuid,text,integer),
  public.fair_commit_v2(uuid,text,uuid,integer,jsonb,jsonb,text,text) to service_role;
create function public.fair_prepare(p_id uuid, p_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare room public.fair_rooms;
begin
  select * into room from public.fair_rooms where id = p_id and p_hash in (white_hash,black_hash);
  if not found then return null; end if;
  if not public.fair_limit('seat:' || p_hash, 60) then return '{"limited":true}'; end if;
  return (to_jsonb(room) - 'white_hash' - 'black_hash') || jsonb_build_object(
    'side', case when room.white_hash = p_hash then 'white' else 'black' end);
end;
$$;
revoke execute on function public.fair_prepare(uuid,text) from public, anon, authenticated;
grant execute on function public.fair_prepare(uuid,text) to service_role;
