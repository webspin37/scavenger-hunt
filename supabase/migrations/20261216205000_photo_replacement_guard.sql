-- Serializes photo replacement for one item and team, and returns the
-- storage path that was current so the client can delete that file.
create or replace function public.replace_team_photo(
  p_item_id uuid,
  p_team_id uuid,
  p_player_id uuid,
  p_photo_path text
) returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
begin
  if p_item_id is null or p_team_id is null or p_photo_path is null or p_photo_path = '' then
    raise exception 'A photo replacement needs an item, a team, and a file path'
      using errcode = '23514';
  end if;

  loop
    select photo_path into v_previous
    from public.submissions
    where fk_item_id = p_item_id
      and fk_team_id = p_team_id
    for update;

    if found then
      update public.submissions
      set fk_player_id = p_player_id,
          fk_last_judge_id = null,
          photo_path = p_photo_path,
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
        p_photo_path, 'Submitted', now()
      );
      return null;
    exception
      when unique_violation then
        -- The other upload committed the first row. Loop, lock it, and replace it.
        null;
    end;
  end loop;
end;
$$;

revoke all on function public.replace_team_photo(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.replace_team_photo(uuid, uuid, uuid, text) to authenticated;

-- A player who can update their row still cannot mark it accepted or rejected.
create or replace function public.guard_submission_status()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.submission_status in ('Accepted', 'Rejected') and not public.is_judge() then
    raise exception 'You no longer have permission to perform this action'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists submissions_guard_status on public.submissions;
create trigger submissions_guard_status
before insert or update on public.submissions
for each row
execute function public.guard_submission_status();
