alter table public.submissions
  add column rejection_reason text,
  add constraint submissions_rejection_reason_check check (
    rejection_reason is null or (submission_status = 'Rejected' and char_length(rejection_reason) between 1 and 250)
  );

-- The review policy restricts direct updates to judges. The submission guard
-- skips repeated decisions, including attempts to edit a reason in place.
grant update (rejection_reason) on public.submissions to authenticated;

create function hunt_private.set_rejection_reason() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.submission_status = 'Rejected' then
    new.rejection_reason := nullif(regexp_replace(new.rejection_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  else
    -- Both a judge's undo and a player's replacement return the entry to Submitted.
    new.rejection_reason := null;
  end if;
  return new;
end;
$$;

revoke all on function hunt_private.set_rejection_reason() from public, anon, authenticated;
create trigger submissions_set_rejection_reason before update of submission_status on public.submissions
for each row when (old.submission_status is distinct from new.submission_status)
execute function hunt_private.set_rejection_reason();
