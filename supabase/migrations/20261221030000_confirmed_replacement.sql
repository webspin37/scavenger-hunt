alter table public.submissions
  add column revision uuid not null default gen_random_uuid();

drop function public.check_off_team_item(uuid);
drop function public.replace_team_photo(uuid, text, public.submission_kind);
drop function hunt_private.save_team_submission(uuid, text, public.submission_kind);

create function hunt_private.save_team_submission(
  p_item_id uuid, p_media_path text, p_kind public.submission_kind, p_expected_revision uuid
) returns table (previous_kind public.submission_kind, previous_path text)
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_player_id uuid := auth.uid();
  v_team_id uuid := public.my_team_id();
  v_submission_id uuid;
  v_revision uuid;
begin
  if v_player_id is null or v_team_id is null or public.is_judge() then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;

  select submission_id, revision, kind, media_path
  into v_submission_id, v_revision, previous_kind, previous_path
  from public.submissions
  where fk_team_id = v_team_id and fk_item_id = p_item_id
  for update;

  if not found and p_expected_revision is null then
    -- Another player can win the first insert while this row is absent.
    insert into public.submissions (fk_team_id, fk_item_id, fk_player_id, kind, media_path)
    values (v_team_id, p_item_id, v_player_id, p_kind, p_media_path)
    on conflict (fk_team_id, fk_item_id) do nothing;
    if found then
      return;
    end if;
  elsif v_revision = p_expected_revision then
    update public.submissions
    set fk_player_id = v_player_id, kind = p_kind, media_path = p_media_path,
        submission_status = 'Submitted'
    where submission_id = v_submission_id;

    if previous_path is not null and previous_path is distinct from p_media_path then
      return next;
    end if;
    return;
  end if;

  raise exception 'This submission changed. Please try again.' using errcode = '23514';
end;
$$;

revoke all on function hunt_private.save_team_submission(uuid, text, public.submission_kind, uuid)
  from public, anon, authenticated;

create function public.check_off_team_item(p_item_id uuid, p_expected_revision uuid default null)
returns table (previous_kind public.submission_kind, previous_path text)
language sql security definer
set search_path = ''
as $$
  select * from hunt_private.save_team_submission(p_item_id, null, 'checkoff', p_expected_revision);
$$;

create function public.replace_team_photo(
  p_item_id uuid, p_media_path text, p_kind public.submission_kind, p_expected_revision uuid default null
) returns table (previous_kind public.submission_kind, previous_path text)
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_kind is null or p_kind not in ('photo', 'video') or p_media_path is null then
    raise exception 'A photo or video and a file path are required' using errcode = '23514';
  end if;
  return query select * from hunt_private.save_team_submission(p_item_id, p_media_path, p_kind, p_expected_revision);
end;
$$;

revoke all on function public.check_off_team_item(uuid, uuid),
  public.replace_team_photo(uuid, text, public.submission_kind, uuid) from public, anon;
grant execute on function public.check_off_team_item(uuid, uuid),
  public.replace_team_photo(uuid, text, public.submission_kind, uuid) to authenticated;

create or replace function hunt_private.guard_submission_write() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_item_type public.item_type;
begin
  if auth.uid() is null then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;

  if tg_op <> 'DELETE' then
    select item_type into v_item_type from public.items where item_id = new.fk_item_id;
    if not found then
      raise exception 'That item was not found' using errcode = '23514';
    end if;
    if (v_item_type = 'IRL' and new.kind <> 'checkoff')
       or (v_item_type = 'Photo' and new.kind <> 'photo')
       or (v_item_type = 'Video' and new.kind <> 'video') then
      raise exception 'That submission type does not match the item' using errcode = '23514';
    end if;
    new.last_modified := statement_timestamp();
  end if;
  if tg_op = 'UPDATE' then
    new.revision := gen_random_uuid();
  end if;

  -- A judge can change the decision after the hunt closes.
  if tg_op = 'UPDATE' and new.submission_status in ('Approved', 'Rejected') then
    if not public.is_judge() or
       (new.submission_id, new.fk_team_id, new.fk_item_id, new.fk_player_id, new.created_at, new.kind, new.media_path)
       is distinct from
       (old.submission_id, old.fk_team_id, old.fk_item_id, old.fk_player_id, old.created_at, old.kind, old.media_path) then
      raise exception 'A review must preserve the submission' using errcode = '42501';
    end if;
    if v_item_type = 'IRL' then
      raise exception 'IRL items are received on the Receive tab.' using errcode = '23514';
    end if;
    if new.submission_status = old.submission_status then
      return null;
    end if;
    new.fk_last_judge_id := auth.uid();
    return new;
  end if;

  if not public.hunt_submissions_open() then
    raise exception 'Submissions are not open' using errcode = '23514';
  end if;
  if tg_op <> 'INSERT' then
    if old.fk_team_id is distinct from public.my_team_id() then
      raise exception 'You no longer have permission to perform this action' using errcode = '42501';
    end if;
    if old.submission_status = 'Approved' then
      raise exception 'That item was already accepted.' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if new.fk_team_id is distinct from public.my_team_id() or new.fk_player_id is distinct from auth.uid()
     or new.submission_status is distinct from 'Submitted' then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;
  new.fk_last_judge_id := null;
  return new;
end;
$$;
