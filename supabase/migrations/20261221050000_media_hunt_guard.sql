drop function public.replace_team_photo(uuid, text, public.submission_kind, uuid);

create function public.replace_team_photo(
  p_item_id uuid, p_media_path text, p_kind public.submission_kind,
  p_expected_started_at timestamptz, p_expected_revision uuid default null
) returns table (previous_kind public.submission_kind, previous_path text)
language plpgsql security definer
set search_path = ''
as $$
declare
  v_started_at timestamptz;
begin
  if p_kind is null or p_kind not in ('photo', 'video') or p_media_path is null then
    raise exception 'A photo or video and a file path are required' using errcode = '23514';
  end if;

  -- Hold the clock steady until the submission commits while allowing other captures.
  select started_at into v_started_at from public.hunt where hunt_id = 1 for share;
  if p_expected_started_at is null or v_started_at is distinct from p_expected_started_at then
    raise exception 'This capture belongs to an earlier hunt.' using errcode = '23514';
  end if;

  return query select * from hunt_private.save_team_submission(p_item_id, p_media_path, p_kind, p_expected_revision);
end;
$$;

revoke all on function public.replace_team_photo(uuid, text, public.submission_kind, timestamptz, uuid)
  from public, anon;
grant execute on function public.replace_team_photo(uuid, text, public.submission_kind, timestamptz, uuid)
  to authenticated;
