do $$
begin
  lock table public.players, public.judges in share row exclusive mode;

  if exists (select 1 from public.players where fk_team_id is null) then
    raise exception 'Every player needs a team' using errcode = '23514',
      hint = 'Resolve the players returned by SELECT player_id FROM public.players WHERE fk_team_id IS NULL before retrying.';
  end if;

  if exists (select 1 from public.players join public.judges on judge_id = player_id) then
    raise exception 'An account has both player and judge profiles' using errcode = '23514',
      hint = 'Resolve the accounts returned by SELECT player_id FROM public.players INTERSECT SELECT judge_id FROM public.judges before retrying.';
  end if;
end;
$$;

alter table public.players alter column fk_team_id set not null;

-- Both profile tables claim the same key. The unique index serializes concurrent
-- joins and judge logins even when the transactions have different snapshots.
create schema hunt_private;
revoke all on schema hunt_private from public, anon, authenticated;

create table hunt_private.profile_ids (user_id uuid primary key);

insert into hunt_private.profile_ids (user_id)
select player_id from public.players
union all
select judge_id from public.judges;

create function hunt_private.sync_profile_id() returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if tg_table_name = 'players' then
    v_user_id := coalesce(new.player_id, old.player_id);
  else
    v_user_id := coalesce(new.judge_id, old.judge_id);
  end if;

  if tg_op = 'DELETE' then
    delete from hunt_private.profile_ids where user_id = v_user_id;
  else
    insert into hunt_private.profile_ids (user_id) values (v_user_id)
    on conflict do nothing;
    if not found then
      raise exception 'Leave before switching between player and judge' using errcode = '23514';
    end if;
  end if;
  return null;
end;
$$;

-- AFTER INSERT runs only for a new profile, so same-role retries keep their key.
create trigger players_sync_profile_id after insert or delete on public.players
for each row execute function hunt_private.sync_profile_id();

create trigger judges_sync_profile_id after insert or delete on public.judges
for each row execute function hunt_private.sync_profile_id();

create function hunt_private.reject_change() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  raise exception '%', tg_argv[0] using errcode = '23514';
end;
$$;

revoke all on function hunt_private.sync_profile_id(), hunt_private.reject_change()
  from public, anon, authenticated;

create trigger players_fixed_membership before update on public.players
for each row when (new.player_id is distinct from old.player_id or new.fk_team_id is distinct from old.fk_team_id)
execute function hunt_private.reject_change('A player must keep the same account and team');

create trigger judges_fixed_account before update on public.judges
for each row when (new.judge_id is distinct from old.judge_id)
execute function hunt_private.reject_change('A judge must keep the same account');

create trigger items_fixed_points before update on public.items
for each row when (new.item_points is distinct from old.item_points)
execute function hunt_private.reject_change('Item point values are fixed');
