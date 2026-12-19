-- Judge unreceive for IRL items.
-- Current status stays the existing irl_receipts row:
--   row present  = Received
--   row absent   = Not Received
-- Unreceive deletes that row. Receive again uses receive_irl_items.
-- Found stays on submissions. Photo and video review are unchanged.
-- No new columns, history table, or unreceive timestamps.

create or replace function public.guard_irl_receipt()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_type public.item_type;
begin
  if tg_op = 'UPDATE' then
    raise exception 'A receipt cannot be changed'
      using errcode = '42501';
  end if;

  if auth.uid() is null or not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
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

create or replace function public.unreceive_irl_item(
  p_team_id uuid,
  p_item_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type public.item_type;
  v_deleted integer;
begin
  if auth.uid() is null or not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;

  if p_team_id is null or p_item_id is null then
    raise exception 'An unreceive needs a team and an item'
      using errcode = '23514';
  end if;

  perform 1
  from public.teams
  where team_id = p_team_id
  for update;

  if not found then
    raise exception 'That team was not found'
      using errcode = '23514';
  end if;

  select i.item_type into v_type
  from public.items i
  where i.item_id = p_item_id;

  if v_type is distinct from 'IRL' then
    raise exception 'Only IRL items can be received'
      using errcode = '23514';
  end if;

  delete from public.irl_receipts
  where fk_team_id = p_team_id
    and fk_item_id = p_item_id;

  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

revoke all on function public.unreceive_irl_item(uuid, uuid) from public, anon;
grant execute on function public.unreceive_irl_item(uuid, uuid) to authenticated;
