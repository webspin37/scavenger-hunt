-- Photo submissions end when the active hunt ends.
-- The final submission (grace) period still runs on the clock, but photos stay closed.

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
          + (h.strategy_minutes + h.active_minutes) * interval '1 minute'
  );
$$;
