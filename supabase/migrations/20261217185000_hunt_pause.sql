-- Pause/resume for the existing one-row hunt clock.
-- replace_team_photo and submissions_guard_status are intentionally unchanged.

alter table public.hunt
  add column paused_at timestamptz,
  add column paused_ms bigint not null default 0;

alter table public.hunt
  add constraint hunt_paused_ms_nonnegative check (paused_ms >= 0);

create or replace function public.hunt_submissions_open()
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (
    select 1
    from public.hunt h
    where h.hunt_id = 1
      and h.started_at is not null
      and h.paused_at is null
      and statement_timestamp()
        >= h.started_at
          + make_interval(secs => h.paused_ms / 1000.0)
          + h.strategy_minutes * interval '1 minute'
      and statement_timestamp()
        < h.started_at
          + make_interval(secs => h.paused_ms / 1000.0)
          + (h.strategy_minutes + h.active_minutes + h.grace_minutes) * interval '1 minute'
  );
$$;

drop function if exists public.hunt_state();

create or replace function public.hunt_state()
returns table (
  strategy_minutes integer,
  active_minutes integer,
  grace_minutes integer,
  started_at timestamptz,
  paused_at timestamptz,
  paused_ms bigint,
  server_now timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    h.strategy_minutes,
    h.active_minutes,
    h.grace_minutes,
    h.started_at,
    h.paused_at,
    h.paused_ms,
    statement_timestamp()
  from public.hunt h
  where h.hunt_id = 1;
$$;

revoke all on function public.hunt_state() from public, anon;
grant execute on function public.hunt_state() to authenticated;

create or replace function public.guard_hunt_clock()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_effective_start timestamptz;
  v_clock_now timestamptz;
  v_grace_end timestamptz;
  v_pause_delta bigint;
begin
  if not public.is_judge() or auth.uid() is null then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if new.hunt_id is distinct from old.hunt_id then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  -- Reset: clear the clock and any pause.
  if old.started_at is not null and new.started_at is null then
    new.paused_at := null;
    new.paused_ms := 0;
    return new;
  end if;

  if old.started_at is not null then
    if new.strategy_minutes is distinct from old.strategy_minutes
       or new.active_minutes is distinct from old.active_minutes
       or new.grace_minutes is distinct from old.grace_minutes then
      raise exception 'Hunt timing is locked. Reset the clock before changing it.'
        using errcode = '23514';
    end if;
    if new.started_at is not null and new.started_at is distinct from old.started_at then
      raise exception 'The start time cannot be moved. Reset the clock to start over.'
        using errcode = '23514';
    end if;
  elsif new.started_at is not null then
    new.started_at := statement_timestamp();
    new.paused_at := null;
    new.paused_ms := 0;
    return new;
  end if;

  -- Resume: fold the open pause into paused_ms.
  if old.paused_at is not null and new.paused_at is null then
    if new.paused_ms is distinct from old.paused_ms then
      raise exception 'You no longer have permission to perform this action'
        using errcode = '42501';
    end if;
    v_pause_delta := floor(extract(epoch from (statement_timestamp() - old.paused_at)) * 1000);
    if v_pause_delta < 0 then
      v_pause_delta := 0;
    end if;
    new.paused_ms := old.paused_ms + v_pause_delta;
    new.paused_at := null;
    return new;
  end if;

  -- Pause: freeze at the database statement time.
  if old.paused_at is null and new.paused_at is not null then
    if old.started_at is null then
      raise exception 'The hunt has not started.'
        using errcode = '23514';
    end if;
    if new.paused_ms is distinct from old.paused_ms then
      raise exception 'You no longer have permission to perform this action'
        using errcode = '42501';
    end if;
    v_effective_start := old.started_at + make_interval(secs => old.paused_ms / 1000.0);
    v_clock_now := statement_timestamp();
    v_grace_end := v_effective_start
      + (old.strategy_minutes + old.active_minutes + old.grace_minutes) * interval '1 minute';
    if v_clock_now < v_effective_start or v_clock_now >= v_grace_end then
      raise exception 'The hunt cannot be paused in this state.'
        using errcode = '23514';
    end if;
    new.paused_at := statement_timestamp();
    return new;
  end if;

  if new.paused_at is distinct from old.paused_at
     or new.paused_ms is distinct from old.paused_ms then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  return new;
end;
$$;
