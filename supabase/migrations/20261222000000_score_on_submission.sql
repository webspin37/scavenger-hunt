-- Keep the receipt history read-only. Scores come from team submissions.
drop function public.receive_irl_items(uuid, uuid[]);
drop function public.unreceive_irl_item(uuid, uuid);

alter policy "review submission" on public.submissions
with check (
  public.is_judge() and fk_last_judge_id = auth.uid() and submission_status in ('Submitted', 'Rejected')
);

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

  -- Judges can reject any submission or undo a rejection even after the hunt closes.
  if tg_op = 'UPDATE' and public.is_judge() then
    if (new.submission_id, new.fk_team_id, new.fk_item_id, new.fk_player_id, new.created_at, new.kind, new.media_path)
       is distinct from
       (old.submission_id, old.fk_team_id, old.fk_item_id, old.fk_player_id, old.created_at, old.kind, old.media_path) then
      raise exception 'A review must preserve the submission' using errcode = '42501';
    end if;
    if new.submission_status = old.submission_status then
      return null;
    end if;
    if new.submission_status = 'Rejected'
       or (old.submission_status = 'Rejected' and new.submission_status = 'Submitted') then
      new.fk_last_judge_id := auth.uid();
      return new;
    end if;
    raise exception 'A judge can only reject a submission or undo a rejection' using errcode = '23514';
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
