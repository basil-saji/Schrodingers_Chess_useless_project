-- Non-sensitive schema readiness for the service-side protocol endpoint.
create function public.fair_protocol_health()
returns integer language sql stable security definer set search_path = '' as $$
  select case when
    to_regprocedure('public.fair_create(text,text,jsonb)') is not null
    and to_regprocedure('public.fair_join(text,text)') is not null
    and to_regprocedure('public.fair_expire(uuid)') is not null
    and to_regprocedure('public.fair_read(uuid,text,integer)') is not null
    and to_regprocedure('public.fair_prepare(uuid,text)') is not null
    and to_regprocedure('public.fair_commit_v2(uuid,text,uuid,integer,jsonb,jsonb,text,text)') is not null
    and to_regprocedure('public.fair_limit(text,integer)') is not null
    and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null
    and exists (
      select 1 from pg_catalog.pg_trigger
      where tgrelid = to_regclass('public.fair_rooms') and tgname = 'fair_version' and tgenabled in ('O','A')
    )
    then 3 else null end;
$$;
revoke execute on function public.fair_protocol_health() from public, anon, authenticated;
grant execute on function public.fair_protocol_health() to service_role;
