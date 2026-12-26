\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
set local statement_timeout = '15s';

-- Build the history through the APIs available at 20261221050000.
do $$
declare
  player uuid := gen_random_uuid();
  judge uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  checked uuid := gen_random_uuid();
  receipt_only uuid := gen_random_uuid();
  clip uuid := gen_random_uuid();
  photo uuid := gen_random_uuid();
  hunt_start timestamptz;
begin
  if exists (select from public.teams) or exists (select from public.items) then
    raise exception 'Run the upgrade test on an empty disposable database';
  end if;
  insert into auth.users (id) values (player), (judge);
  insert into public.teams (team_id, team_name, team_join_code) values (team, 'Green', 'fixture-green');
  insert into public.players (player_id, player_name, fk_team_id) values (player, 'Jo', team);
  insert into public.judges (judge_id) values (judge);
  insert into public.items (item_id, item_name, item_points, item_type) values
    (checked, 'Coin', 1, 'IRL'), (receipt_only, 'Acorn', 2, 'IRL'),
    (clip, 'Dance', 3, 'Any'), (photo, 'Leaf', 4, 'Photo');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.hunt set strategy_minutes = 0, started_at = now() where hunt_id = 1
    returning started_at into strict hunt_start;
  perform public.receive_irl_items(team, array[checked, receipt_only]);

  perform set_config('request.jwt.claim.sub', player::text, true);
  perform public.check_off_team_item(checked);
  perform public.replace_team_photo(clip, team || '/dance.mp4', 'video', hunt_start);
  perform public.replace_team_photo(photo, team || '/leaf.jpg', 'photo', hunt_start);

  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.submissions set submission_status = 'Approved' where fk_item_id = clip;
  update public.submissions set submission_status = 'Rejected' where fk_item_id = photo;
  assert (select count(*) = 2 from public.irl_receipts);
  assert (select count(*) = 3 and count(distinct submission_status) = 3 from public.submissions);
  reset role;
end;
$$;

create temp table original_submissions as table public.submissions;
create temp table original_receipts as table public.irl_receipts;
create temp table original_clock as table public.hunt;

\ir ../migrations/20261222000000_score_on_submission.sql
\ir ../migrations/20261222010000_end_hunt.sql
\ir ../migrations/20261222020000_rejection_reason.sql

do $$
declare
  approved public.submissions%rowtype;
  rejected public.submissions%rowtype;
  hunt_start timestamptz;
begin
  assert (select h.ended_at is null and to_jsonb(h) - 'ended_at' = to_jsonb(o)
          from public.hunt h cross join original_clock o), 'Upgrade changed the running clock';
  assert not exists (
    select from original_submissions a full join public.submissions b using (submission_id)
    where b.rejection_reason is not null or to_jsonb(a) is distinct from to_jsonb(b) - 'rejection_reason'
  ), 'Upgrade changed submissions or created a submission for a receipt';
  assert not exists (
    select from original_receipts a full join public.irl_receipts b using (receipt_id)
    where a is distinct from b
  ), 'Upgrade changed receipt history';

  select * into strict approved from public.submissions where submission_status = 'Approved';
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', approved.fk_player_id::text, true);
  select started_at into strict hunt_start from public.hunt_state();
  assert public.hunt_submissions_open();
  delete from public.submissions where submission_id = approved.submission_id;
  assert not found, 'Player cleared approved media';
  begin
    perform public.replace_team_photo(approved.fk_item_id, approved.fk_team_id || '/new.mp4',
      'video', hunt_start, approved.revision);
    raise exception 'Player replaced approved media';
  exception when check_violation then
    assert sqlerrm = 'That item was already accepted.', sqlerrm;
  end;
  begin
    perform public.check_off_team_item(approved.fk_item_id, approved.revision);
    raise exception 'Player replaced approved media with a checkoff';
  exception when check_violation then
    assert sqlerrm = 'That item was already accepted.', sqlerrm;
  end;

  perform set_config('request.jwt.claim.sub', approved.fk_last_judge_id::text, true);
  begin
    update public.hunt set started_at = null where hunt_id = 1 and started_at = hunt_start;
    raise exception 'Judge reset the running hunt after upgrade';
  exception when check_violation then
    assert sqlerrm = 'End the hunt or wait for it to finish before resetting the clock.', sqlerrm;
  end;
  assert public.hunt_submissions_open();
  update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = hunt_start and ended_at is null;
  assert found and (select ended_at = statement_timestamp() and started_at = hunt_start from public.hunt_state());
  assert not public.hunt_submissions_open();
  begin
    update public.submissions set submission_status = 'Submitted' where submission_id = approved.submission_id;
    raise exception 'Judge unlocked approved media without a rejection';
  exception when check_violation then null;
  end;
  update public.submissions set submission_status = 'Rejected', rejection_reason = 'Missing teammate.'
    where submission_id = approved.submission_id and revision = approved.revision
    returning * into strict rejected;
  assert rejected.submission_status = 'Rejected' and rejected.revision <> approved.revision
    and rejected.rejection_reason = 'Missing teammate.';
  update public.submissions set submission_status = 'Submitted'
    where submission_id = rejected.submission_id and revision = rejected.revision;
  assert found and exists (select from public.submissions where submission_id = approved.submission_id
    and revision <> rejected.revision and submission_status = 'Submitted' and rejection_reason is null
    and media_path = approved.media_path);
end;
$$;

rollback;
