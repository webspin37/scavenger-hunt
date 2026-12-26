alter table public.hunt add column ended_at timestamptz;

drop function public.hunt_state();
create function public.hunt_state()
returns table (
  strategy_minutes integer,
  active_minutes integer,
  grace_minutes integer,
  started_at timestamptz,
  paused_at timestamptz,
  paused_ms bigint,
  ended_at timestamptz,
  server_now timestamptz
)
language sql stable security invoker
set search_path = ''
as $$
  select h.strategy_minutes, h.active_minutes, h.grace_minutes, h.started_at,
         h.paused_at, h.paused_ms, h.ended_at, statement_timestamp()
  from public.hunt h where h.hunt_id = 1;
$$;

revoke all on function public.hunt_state() from public, anon;
grant execute on function public.hunt_state() to authenticated;

create or replace function public.hunt_submissions_open() returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.hunt h
    where h.hunt_id = 1
      and h.started_at is not null
      and h.ended_at is null
      and h.paused_at is null
      and statement_timestamp() >= h.started_at + make_interval(secs => h.paused_ms / 1000.0)
        + h.strategy_minutes * interval '1 minute'
      and statement_timestamp() < h.started_at + make_interval(secs => h.paused_ms / 1000.0)
        + (h.strategy_minutes + h.active_minutes) * interval '1 minute'
  );
$$;

create or replace function public.guard_hunt_clock() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := statement_timestamp();
  v_elapsed interval;
  v_finished boolean;
begin
  if not public.is_judge() or auth.uid() is null or new.hunt_id is distinct from old.hunt_id then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;

  -- A paused hunt stays in the phase where the judge paused it.
  v_elapsed := coalesce(old.paused_at, v_now) - old.started_at - make_interval(secs => old.paused_ms / 1000.0);
  v_finished := v_elapsed >= (old.strategy_minutes + old.active_minutes + old.grace_minutes) * interval '1 minute';

  if old.started_at is not null and new.started_at is null then
    if new.ended_at is not null and new.ended_at is distinct from old.ended_at then
      raise exception 'Choose either End hunt or Reset clock' using errcode = '23514';
    end if;
    if old.ended_at is null and not v_finished then
      raise exception 'End the hunt or wait for it to finish before resetting the clock.' using errcode = '23514';
    end if;
    new.ended_at := null;
    new.paused_at := null;
    new.paused_ms := 0;
    return new;
  end if;

  if old.ended_at is not null then
    raise exception 'The hunt has already ended.' using errcode = '23514';
  end if;
  if new.paused_ms is distinct from old.paused_ms then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;
  if old.started_at is null then
    if new.ended_at is not null or new.paused_at is not null then
      raise exception 'The hunt has not started.' using errcode = '23514';
    end if;
    if new.started_at is not null then
      new.started_at := v_now;
    end if;
    return new;
  end if;

  if (new.strategy_minutes, new.active_minutes, new.grace_minutes) is distinct from
     (old.strategy_minutes, old.active_minutes, old.grace_minutes) then
    raise exception 'Hunt timing is locked. Reset the clock before changing it.' using errcode = '23514';
  end if;
  if new.started_at is distinct from old.started_at then
    raise exception 'The start time cannot be moved. Reset the clock to start over.' using errcode = '23514';
  end if;

  if new.ended_at is not null then
    if v_finished or v_elapsed < interval '0' or new.paused_at is distinct from old.paused_at then
      raise exception 'The hunt cannot be ended in this state.' using errcode = '23514';
    end if;
    new.ended_at := v_now;
    new.paused_at := null;
  elsif old.paused_at is not null and new.paused_at is null then
    new.paused_ms := old.paused_ms + greatest(0, floor(extract(epoch from (v_now - old.paused_at)) * 1000)::bigint);
  elsif old.paused_at is null and new.paused_at is not null then
    if v_finished or v_elapsed < interval '0' then
      raise exception 'The hunt cannot be paused in this state.' using errcode = '23514';
    end if;
    new.paused_at := v_now;
  elsif new.paused_at is distinct from old.paused_at then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;
  return new;
end;
$$;
