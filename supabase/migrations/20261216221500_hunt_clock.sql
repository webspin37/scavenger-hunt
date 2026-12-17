-- Hunt clock. Not applied yet: review this file before running it.
-- One row holds the phase lengths and the start instant. The database clock
-- decides the phase. replace_team_photo is intentionally unchanged; the new
-- submission trigger rejects a photo write that falls outside the open window.

create table public.hunt (
  hunt_id smallint primary key default 1,
  strategy_minutes integer not null default 5,
  active_minutes integer not null default 120,
  grace_minutes integer not null default 5,
  started_at timestamptz,
  constraint hunt_one_row check (hunt_id = 1),
  constraint hunt_strategy_minutes_range check (strategy_minutes between 0 and 1440),
  constraint hunt_active_minutes_range check (active_minutes between 1 and 1440),
  constraint hunt_grace_minutes_range check (grace_minutes between 0 and 1440)
);

alter table public.hunt enable row level security;

insert into public.hunt (hunt_id) values (1);

create policy "read hunt"
on public.hunt
for select
to authenticated
using (true);

create policy "judge update hunt"
on public.hunt
for update
to authenticated
using (public.is_judge())
with check (public.is_judge());

revoke all on table public.hunt from public, anon, authenticated;
grant select, update on table public.hunt to authenticated;

-- True only during the active hunt and the final grace period.
-- statement_timestamp() is the start of the write, so an open transaction
-- cannot sleep past the deadline and still pass.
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
      and statement_timestamp() >= h.started_at + h.strategy_minutes * interval '1 minute'
      and statement_timestamp() < h.started_at
        + (h.strategy_minutes + h.active_minutes + h.grace_minutes) * interval '1 minute'
  );
$$;

create or replace function public.hunt_state()
returns table (
  strategy_minutes integer,
  active_minutes integer,
  grace_minutes integer,
  started_at timestamptz,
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
    statement_timestamp()
  from public.hunt h
  where h.hunt_id = 1;
$$;

revoke all on function public.hunt_submissions_open() from public, anon;
revoke all on function public.hunt_state() from public, anon;
grant execute on function public.hunt_submissions_open() to authenticated;
grant execute on function public.hunt_state() to authenticated;

-- Durations freeze once the clock starts. A client-supplied start time is
-- replaced with the database statement time. Clearing started_at is the reset
-- and cannot be combined with a new start in the same update.
create or replace function public.guard_hunt_clock()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not public.is_judge() or auth.uid() is null then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if new.hunt_id is distinct from old.hunt_id then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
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
  end if;

  return new;
end;
$$;

drop trigger if exists hunt_guard_clock on public.hunt;
create trigger hunt_guard_clock
before update on public.hunt
for each row
execute function public.guard_hunt_clock();

-- Closed-window judge reviews may change only submission_status,
-- fk_last_judge_id, and last_modified. Photo, player, team, item, id, and
-- created_at must stay as they are. Any other insert, update, or delete needs
-- the submission window to be open. Judge reviews stay allowed after it closes.
create or replace function public.guard_submission_window()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_review boolean;
begin
  if tg_op = 'DELETE' then
    if not public.hunt_submissions_open() then
      raise exception 'Submissions are not open'
        using errcode = '23514';
    end if;
    return old;
  end if;

  v_review :=
    tg_op = 'UPDATE'
    and auth.uid() is not null
    and public.is_judge()
    and new.fk_last_judge_id is not distinct from auth.uid()
    and new.submission_status is distinct from old.submission_status
    and new.photo_path is not distinct from old.photo_path
    and new.fk_player_id is not distinct from old.fk_player_id
    and new.fk_team_id is not distinct from old.fk_team_id
    and new.fk_item_id is not distinct from old.fk_item_id
    and new.submission_id is not distinct from old.submission_id
    and new.created_at is not distinct from old.created_at;

  if v_review then
    return new;
  end if;

  if not public.hunt_submissions_open() then
    raise exception 'Submissions are not open'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists submissions_guard_window on public.submissions;
create trigger submissions_guard_window
before insert or update or delete on public.submissions
for each row
execute function public.guard_submission_window();

revoke all on function public.guard_hunt_clock() from public, anon;
revoke all on function public.guard_submission_window() from public, anon;
grant execute on function public.guard_hunt_clock() to authenticated;
grant execute on function public.guard_submission_window() to authenticated;

alter publication supabase_realtime add table public.hunt;

-- Same team-folder rule as before, plus the submission window.
drop policy if exists "players upload photos" on storage.objects;
create policy "players upload photos"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'photos'
  and public.my_team_id() is not null
  and (storage.foldername(name))[1] = public.my_team_id()::text
  and public.hunt_submissions_open()
);
