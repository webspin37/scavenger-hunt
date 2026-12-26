-- Check the rows under the same lock used to change the submission table.
do $$
declare
  v_invalid uuid;
begin
  lock table public.submissions in access exclusive mode;

  select s.submission_id into v_invalid
  from public.submissions s
  left join public.players p on (p.player_id, p.fk_team_id) = (s.fk_player_id, s.fk_team_id)
  where p.player_id is null or s.fk_item_id is null or s.submission_status is null
     or s.submission_status = 'Not Started'
  limit 1;
  if found then
    raise exception 'Submission % needs an item, a player on its team and a current status', v_invalid
      using errcode = '23514';
  end if;

  select s.submission_id into v_invalid
  from public.submissions s join public.items i on i.item_id = s.fk_item_id
  where case
    when i.item_type = 'IRL' then s.photo_path is not null
    when s.photo_path is null then i.item_type <> 'Any'
    when s.photo_path ~* '^[^/]+/[a-z0-9_-]+\.jpe?g$' then i.item_type = 'Video'
    when s.photo_path ~* '^[^/]+/[a-z0-9_-]+\.(mp4|webm|mov|qt)$' then i.item_type = 'Photo'
    else true
  end
  limit 1;
  if found then
    raise exception 'Submission % has an incompatible media path or item category', v_invalid
      using errcode = '23514';
  end if;
end;
$$;

drop function public.replace_team_photo(uuid, uuid, uuid, text);
drop function public.check_off_team_item(uuid, uuid, uuid);
drop policy "submit team item" on public.submissions;
drop policy "replace team submission" on public.submissions;
drop policy "review submission" on public.submissions;
drop policy "clear team submission" on public.submissions;
drop trigger guard_any_submission_type on public.submissions;
drop trigger submissions_guard_edit on public.submissions;
drop trigger submissions_guard_status on public.submissions;
drop trigger submissions_guard_window on public.submissions;
drop function public.guard_any_submission_type();
drop function public.guard_submission_edit();
drop function public.guard_submission_status();
drop function public.guard_submission_window();

create type public.submission_status as enum ('Submitted', 'Approved', 'Rejected');
create type public.submission_kind as enum ('photo', 'video', 'checkoff');

alter table public.players add unique (player_id, fk_team_id);

-- Renaming in place carries the team-folder check and storage cleanup policy with it.
alter table public.submissions rename column photo_path to media_path;
alter table public.submissions
  alter column fk_team_id set not null,
  alter column fk_item_id set not null,
  drop constraint submissions_fk_player_id_fkey,
  add foreign key (fk_player_id, fk_team_id) references public.players (player_id, fk_team_id),
  alter column submission_status drop default,
  alter column submission_status type public.submission_status
    using submission_status::text::public.submission_status,
  alter column submission_status set not null,
  add column kind public.submission_kind;
alter table public.submissions alter column submission_status set default 'Submitted';
drop type public."Item Status";

update public.submissions set kind = case
  when media_path is null then 'checkoff'::public.submission_kind
  when media_path ~* '\.(mp4|webm|mov|qt)$' then 'video'::public.submission_kind
  else 'photo'::public.submission_kind
end;

alter table public.submissions
  alter column kind set not null,
  add constraint submissions_kind_matches_media_path check (
    case kind
      when 'checkoff' then media_path is null
      when 'photo' then media_path is not null and media_path ~* '^[^/]+/[a-z0-9_-]+\.jpe?g$'
      when 'video' then media_path is not null and media_path ~* '^[^/]+/[a-z0-9_-]+\.(mp4|webm|mov|qt)$'
    end
  );

revoke insert, update on public.submissions from public, anon, authenticated;
grant update (submission_status) on public.submissions to authenticated;

create policy "review submission" on public.submissions for update to authenticated
using (public.is_judge())
with check (
  public.is_judge() and fk_last_judge_id = auth.uid() and submission_status in ('Approved', 'Rejected')
);

create policy "clear team submission" on public.submissions for delete to authenticated
using (fk_team_id = public.my_team_id() and submission_status <> 'Approved');

create function hunt_private.guard_submission_write() returns trigger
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
  if tg_op = 'UPDATE' and v_item_type = 'Any' and new.kind is distinct from old.kind then
    raise exception 'Remove the current submission before choosing another type.' using errcode = '23514';
  end if;
  new.fk_last_judge_id := null;
  return new;
end;
$$;

revoke all on function hunt_private.guard_submission_write() from public, anon, authenticated;
create trigger submissions_guard_write before insert or update or delete on public.submissions
for each row execute function hunt_private.guard_submission_write();

create function hunt_private.save_team_submission(
  p_item_id uuid, p_media_path text, p_kind public.submission_kind
) returns text
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_player_id uuid := auth.uid();
  v_team_id uuid := public.my_team_id();
  v_previous text;
begin
  if v_player_id is null or v_team_id is null or public.is_judge() then
    raise exception 'You no longer have permission to perform this action' using errcode = '42501';
  end if;

  loop
    select media_path into v_previous
    from public.submissions
    where fk_team_id = v_team_id and fk_item_id = p_item_id
    for update;

    if found then
      update public.submissions
      set fk_player_id = v_player_id, kind = p_kind, media_path = p_media_path,
          submission_status = 'Submitted'
      where fk_team_id = v_team_id and fk_item_id = p_item_id;
      return v_previous;
    end if;

    -- A concurrent first submission wins the insert. Lock that row before replacing it.
    insert into public.submissions (fk_team_id, fk_item_id, fk_player_id, kind, media_path)
    values (v_team_id, p_item_id, v_player_id, p_kind, p_media_path)
    on conflict (fk_team_id, fk_item_id) do nothing;
    if found then
      return null;
    end if;
  end loop;
end;
$$;

revoke all on function hunt_private.save_team_submission(uuid, text, public.submission_kind)
  from public, anon, authenticated;

create function public.replace_team_photo(
  p_item_id uuid, p_media_path text, p_kind public.submission_kind
) returns text
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_kind is null or p_kind not in ('photo', 'video') or p_media_path is null then
    raise exception 'A photo or video and a file path are required' using errcode = '23514';
  end if;
  return hunt_private.save_team_submission(p_item_id, p_media_path, p_kind);
end;
$$;

create function public.check_off_team_item(p_item_id uuid) returns text
language sql security definer
set search_path = ''
as $$
  select hunt_private.save_team_submission(p_item_id, null, 'checkoff');
$$;

revoke all on function public.replace_team_photo(uuid, text, public.submission_kind),
  public.check_off_team_item(uuid) from public, anon;
grant execute on function public.replace_team_photo(uuid, text, public.submission_kind),
  public.check_off_team_item(uuid) to authenticated;
