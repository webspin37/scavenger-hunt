-- IRL receiving. Not applied yet: review this file before running it.
--
-- Found stays on submissions (the player checkoff). Received is a separate
-- row so clearing Found cannot remove points, and a player update cannot
-- write the receipt columns.
--
-- Existing IRL checkoffs are left as Found and are not backfilled into
-- irl_receipts. They do not become official points until a judge receives
-- them. Photo and video rows are not modified.
--
-- The wide-open "Allow authenticated insert/update on submissions" policies
-- stay in place. The older team insert/update policies require status
-- 'pending', and the app writes 'Submitted', so those older policies do not
-- authorize photo replacement or checkoff. Dropping the open policies would
-- break that path. Cross-team player writes are rejected in
-- guard_submission_status instead.
--
-- Duplicate credit: unique (fk_team_id, fk_item_id) plus INSERT ... ON
-- CONFLICT DO NOTHING. Concurrent judges also lock the team row first, so
-- the second transaction waits and then inserts nothing.

create table public.irl_receipts (
  receipt_id uuid primary key default gen_random_uuid(),
  fk_team_id uuid not null references public.teams (team_id),
  fk_item_id uuid not null references public.items (item_id),
  received_by uuid not null references public.judges (judge_id),
  received_at timestamptz not null,
  constraint irl_receipts_team_item_key unique (fk_team_id, fk_item_id)
);

alter table public.irl_receipts enable row level security;

revoke all on table public.irl_receipts from public, anon, authenticated;
grant select on table public.irl_receipts to authenticated;

create policy "judges read irl receipts"
on public.irl_receipts
for select
to authenticated
using (public.is_judge());

create policy "players read own team irl receipts"
on public.irl_receipts
for select
to authenticated
using (fk_team_id = public.my_team_id());

-- No insert, update, or delete policy. Writes go through receive_irl_items,
-- which is security definer. This trigger still runs and is the backstop:
-- auth.uid() is the JWT subject, not the function owner.
create or replace function public.guard_irl_receipt()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_type public.item_type;
begin
  if tg_op <> 'INSERT' then
    raise exception 'A receipt cannot be changed'
      using errcode = '42501';
  end if;

  if auth.uid() is null or not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  select i.item_type into v_type
  from public.items i
  where i.item_id = new.fk_item_id;

  if v_type is distinct from 'IRL' then
    raise exception 'Only IRL items can be received'
      using errcode = '23514';
  end if;

  if not exists (select 1 from public.teams t where t.team_id = new.fk_team_id) then
    raise exception 'That team was not found'
      using errcode = '23514';
  end if;

  new.received_by := auth.uid();
  new.received_at := statement_timestamp();
  return new;
end;
$$;

drop trigger if exists irl_receipts_guard on public.irl_receipts;
create trigger irl_receipts_guard
before insert or update or delete on public.irl_receipts
for each row
execute function public.guard_irl_receipt();

revoke all on function public.guard_irl_receipt() from public, anon;
grant execute on function public.guard_irl_receipt() to authenticated;

create or replace function public.receive_irl_items(
  p_team_id uuid,
  p_item_ids uuid[]
) returns table (item_id uuid, inserted boolean)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if p_team_id is null then
    raise exception 'A receipt needs a team'
      using errcode = '23514';
  end if;

  if p_item_ids is null or cardinality(p_item_ids) = 0 then
    return;
  end if;

  perform 1
  from public.teams
  where team_id = p_team_id
  for update;

  if not found then
    raise exception 'That team was not found'
      using errcode = '23514';
  end if;

  return query
  with requested as (
    select distinct i.item_id
    from public.items i
    where i.item_id = any (p_item_ids)
      and i.item_type = 'IRL'
  ),
  inserted as (
    insert into public.irl_receipts (fk_team_id, fk_item_id, received_by, received_at)
    select p_team_id, r.item_id, auth.uid(), statement_timestamp()
    from requested r
    on conflict (fk_team_id, fk_item_id) do nothing
    returning fk_item_id
  )
  select r.item_id, (ins.fk_item_id is not null) as inserted
  from requested r
  left join inserted ins on ins.fk_item_id = r.item_id;
end;
$$;

revoke all on function public.receive_irl_items(uuid, uuid[]) from public, anon;
grant execute on function public.receive_irl_items(uuid, uuid[]) to authenticated;

-- Players may only write Found for their own team. Judges are unchanged.
-- Approved and Rejected stay judge-only. The enum value is Approved.
create or replace function public.guard_submission_status()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.submission_status in ('Approved', 'Rejected') and not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if not public.is_judge() then
    if auth.uid() is null
       or public.my_team_id() is null
       or new.fk_player_id is distinct from auth.uid()
       or new.fk_team_id is distinct from public.my_team_id() then
      raise exception 'You no longer have permission to perform this action'
        using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and old.fk_team_id is distinct from public.my_team_id() then
      raise exception 'You no longer have permission to perform this action'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- Same checkoff as before, plus the caller's team and player must match.
create or replace function public.check_off_team_item(
  p_item_id uuid,
  p_team_id uuid,
  p_player_id uuid
) returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
  v_status public."Item Status";
  v_item_type public.item_type;
begin
  if p_item_id is null or p_team_id is null or p_player_id is null then
    raise exception 'A checkoff needs an item, a team, and a player'
      using errcode = '23514';
  end if;

  if auth.uid() is null
     or p_player_id is distinct from auth.uid()
     or p_team_id is distinct from public.my_team_id() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  select i.item_type into v_item_type
  from public.items i
  where i.item_id = p_item_id;

  if not found then
    raise exception 'That item was not found'
      using errcode = '23514';
  end if;

  if v_item_type not in ('IRL', 'Any') then
    raise exception 'That item cannot be checked off without a file'
      using errcode = '23514';
  end if;

  loop
    select photo_path, submission_status into v_previous, v_status
    from public.submissions
    where fk_item_id = p_item_id
      and fk_team_id = p_team_id
    for update;

    if found then
      if v_status = 'Approved' then
        raise exception 'That item was already accepted.'
          using errcode = '23514';
      end if;

      update public.submissions
      set fk_player_id = p_player_id,
          fk_last_judge_id = null,
          photo_path = null,
          submission_status = 'Submitted',
          last_modified = now()
      where fk_item_id = p_item_id
        and fk_team_id = p_team_id;
      return v_previous;
    end if;

    begin
      insert into public.submissions (
        fk_item_id, fk_team_id, fk_player_id, fk_last_judge_id,
        photo_path, submission_status, last_modified
      ) values (
        p_item_id, p_team_id, p_player_id, null,
        null, 'Submitted', now()
      );
      return null;
    exception
      when unique_violation then
        null;
    end;
  end loop;
end;
$$;

alter publication supabase_realtime add table public.irl_receipts;
