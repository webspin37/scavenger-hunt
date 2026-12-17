-- Item categories for completion method and score grouping.
-- Existing items become Photo via the column default. Submission rows are unchanged.

create type public.item_type as enum ('IRL', 'Photo', 'Video', 'Any');

alter table public.items
  add column item_type public.item_type not null default 'Photo';

-- Reject file uploads for IRL-only items. Photo, Video, and Any stay allowed.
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
  v_item_type public.item_type;
begin
  if p_item_id is null or p_team_id is null or p_photo_path is null or p_photo_path = '' then
    raise exception 'A photo replacement needs an item, a team, and a file path'
      using errcode = '23514';
  end if;

  select i.item_type into v_item_type
  from public.items i
  where i.item_id = p_item_id;

  if not found then
    raise exception 'That item was not found'
      using errcode = '23514';
  end if;

  if v_item_type = 'IRL' then
    raise exception 'That item is completed in person, not with a file'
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

-- IRL / Any checkoff: one row per team and item, no file path.
-- Returns the previous storage path so the client can delete that file after success.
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

revoke all on function public.check_off_team_item(uuid, uuid, uuid) from public, anon;
grant execute on function public.check_off_team_item(uuid, uuid, uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'videos',
  'videos',
  true,
  52428800,
  array['video/mp4', 'video/webm', 'video/quicktime']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "players upload videos" on storage.objects;
create policy "players upload videos"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'videos'
  and public.my_team_id() is not null
  and (storage.foldername(name))[1] = public.my_team_id()::text
  and public.hunt_submissions_open()
);
