create function public.guard_any_submission_type() returns trigger
language plpgsql
set search_path = public
as $$
declare
  video_pattern constant text := '\.(mp4|webm|mov|qt)$';
begin
  if exists (select 1 from public.items where item_id = old.fk_item_id and item_type = 'Any')
     and (nullif(old.photo_path, '') ~* video_pattern) is distinct from
         (nullif(new.photo_path, '') ~* video_pattern) then
    raise exception 'Remove the current submission before choosing another type.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger guard_any_submission_type
before update of photo_path on public.submissions
for each row when (old.photo_path is distinct from new.photo_path)
execute function public.guard_any_submission_type();
