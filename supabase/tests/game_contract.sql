\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
set local statement_timeout = '15s';

create function pg_temp.expect_denied(command text, id uuid default null, path text default null)
returns void language plpgsql as $$
begin
  execute command using id, path;
  raise exception 'Expected denial: % (%, %)', command, id, path;
exception when insufficient_privilege or check_violation then
  return;
end;
$$;

create function pg_temp.expect_check(command text, id uuid, expected uuid)
returns void language plpgsql as $$
begin
  execute command using id, expected;
  raise exception 'Expected SQLSTATE 23514: % (%, %)', command, id, expected;
exception when check_violation then
  return;
end;
$$;

create function pg_temp.expect_media_check(
  item_id uuid, path text, kind public.submission_kind, started_at timestamptz,
  revision uuid default null, expected_message text default null
) returns void language plpgsql as $$
begin
  perform public.replace_team_photo(item_id, path, kind, started_at, revision);
  raise exception 'Expected SQLSTATE 23514 for % submission to %', kind, item_id;
exception when check_violation then
  assert expected_message is null or sqlerrm = expected_message, sqlerrm;
end;
$$;

create function pg_temp.check_decisions(entry public.submissions, judge uuid, second_judge uuid)
returns void language plpgsql as $$
declare
  rejected public.submissions%rowtype;
  restored public.submissions%rowtype;
  decision_fields text[] := array['submission_status', 'rejection_reason', 'fk_last_judge_id', 'revision', 'last_modified'];
begin
  assert entry.submission_status = 'Submitted' and entry.fk_last_judge_id is null and entry.rejection_reason is null;
  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.submissions set submission_status = 'Rejected', rejection_reason = E' \tWrong  item.\r\n'
    where submission_id = entry.submission_id and revision = entry.revision
      and submission_status = 'Submitted' and media_path is not distinct from entry.media_path
    returning * into strict rejected;
  assert rejected.submission_status = 'Rejected' and rejected.fk_last_judge_id = judge
    and rejected.rejection_reason = 'Wrong  item.'
    and rejected.revision <> entry.revision and rejected.last_modified = statement_timestamp();
  assert to_jsonb(rejected) - decision_fields = to_jsonb(entry) - decision_fields,
    'Rejection changed the submitted content';

  perform set_config('request.jwt.claim.sub', second_judge::text, true);
  update public.submissions set rejection_reason = 'Changed reason' where submission_id = entry.submission_id;
  assert not found, 'A reason was edited separately from the decision';
  update public.submissions set submission_status = 'Rejected', rejection_reason = null
    where submission_id = entry.submission_id;
  assert not found, 'Duplicate rejection updated the submission';
  assert (select s = rejected from public.submissions s where submission_id = entry.submission_id);
  update public.submissions set submission_status = 'Submitted'
    where submission_id = entry.submission_id and revision = entry.revision;
  assert not found, 'Stale decision overwrote a rejection';

  update public.submissions set submission_status = 'Submitted'
    where submission_id = entry.submission_id and revision = rejected.revision and submission_status = 'Rejected'
    returning * into strict restored;
  assert restored.submission_status = 'Submitted' and restored.fk_last_judge_id = second_judge
    and restored.rejection_reason is null
    and restored.revision <> rejected.revision and restored.last_modified = statement_timestamp();
  assert to_jsonb(restored) - decision_fields = to_jsonb(entry) - decision_fields,
    'Undo changed the submitted content';

  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.submissions set submission_status = 'Submitted' where submission_id = entry.submission_id;
  assert not found, 'Duplicate undo updated the submission';
  update public.submissions set submission_status = 'Rejected', rejection_reason = 'Stale reason'
    where submission_id = entry.submission_id and revision = entry.revision;
  assert not found, 'Stale rejection overwrote the undo';
  assert (select s = restored from public.submissions s where submission_id = entry.submission_id);
end;
$$;

create function pg_temp.check_optional_reason(item uuid) returns void language plpgsql as $$
declare
  original public.submissions%rowtype;
  reason text;
begin
  select * into strict original from public.submissions where fk_item_id = item;
  perform pg_temp.expect_check($q$
    update submissions set submission_status = 'Rejected', rejection_reason = repeat('é', 251)
      where submission_id = $1 and revision = $2
  $q$, original.submission_id, original.revision);
  assert (select s = original from public.submissions s where submission_id = original.submission_id),
    'An oversized reason changed the decision';

  update public.submissions set submission_status = 'Rejected' where submission_id = original.submission_id
    returning rejection_reason into strict reason;
  assert reason is null, 'A reason should be optional';
  update public.submissions set submission_status = 'Submitted' where submission_id = original.submission_id;
  update public.submissions set submission_status = 'Rejected', rejection_reason = E' \t\n\r '
    where submission_id = original.submission_id returning rejection_reason into strict reason;
  assert reason is null, 'Blank reason was stored';
  update public.submissions set submission_status = 'Submitted' where submission_id = original.submission_id;
  update public.submissions set submission_status = 'Rejected', rejection_reason = ' ' || repeat('é', 250) || ' '
    where submission_id = original.submission_id returning rejection_reason into strict reason;
  assert reason = repeat('é', 250), 'Valid reason was truncated';
  update public.submissions set submission_status = 'Submitted' where submission_id = original.submission_id;
end;
$$;

do $$
declare
  media_rpc regprocedure := 'public.replace_team_photo(uuid, text, public.submission_kind, timestamptz, uuid)';
  hunt_start timestamptz;
  player uuid := gen_random_uuid();
  teammate uuid := gen_random_uuid();
  rival uuid := gen_random_uuid();
  judge uuid := gen_random_uuid();
  second_judge uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  physical uuid := gen_random_uuid();
  photo uuid := gen_random_uuid();
  video uuid := gen_random_uuid();
  flexible uuid := gen_random_uuid();
  any_checkoff uuid := gen_random_uuid();
  any_photo uuid := gen_random_uuid();
  first_path text := team || '/first.jpg';
  next_path text := team || '/next.jpg';
  clip text := team || '/clip.mp4';
  entry public.submissions%rowtype;
  prior public.submissions%rowtype;
  replacement record;
  cleanup record;
  photo_revision uuid;
  reviewed_revision uuid;
begin
  assert has_column_privilege('authenticated', 'public.submissions', 'rejection_reason', 'update')
    and not has_column_privilege('anon', 'public.submissions', 'rejection_reason', 'update')
    and not has_column_privilege('authenticated', 'public.submissions', 'rejection_reason', 'insert'),
    'Unexpected rejection reason grants';
  assert exists (select from pg_publication_tables where pubname = 'supabase_realtime'
    and schemaname = 'public' and tablename = 'submissions' and 'rejection_reason' = any(attnames)),
    'Realtime must publish rejection_reason';
  assert has_function_privilege('authenticated', 'public.hunt_state()', 'execute')
    and not has_function_privilege('anon', 'public.hunt_state()', 'execute'), 'Unexpected clock RPC grants';
  assert has_column_privilege('authenticated', 'public.hunt', 'ended_at', 'select')
    and has_column_privilege('authenticated', 'public.hunt', 'ended_at', 'update');
  assert exists (select from pg_publication_tables where pubname = 'supabase_realtime'
    and schemaname = 'public' and tablename = 'hunt' and 'ended_at' = any(attnames)),
    'Realtime must publish ended_at';
  assert to_regprocedure('public.receive_irl_items(uuid, uuid[])') is null
    and to_regprocedure('public.unreceive_irl_item(uuid, uuid)') is null, 'Receipt RPC still available';
  assert not has_table_privilege('authenticated', 'public.irl_receipts', 'insert, update, delete'),
    'Receipt history is writable';
  assert to_regprocedure('public.replace_team_photo(uuid, text, public.submission_kind, uuid)') is null,
    'Legacy media RPC still available';
  assert (select pronargdefaults = 1 from pg_proc where oid = media_rpc), 'Only the revision is optional';
  assert has_function_privilege('authenticated', media_rpc, 'execute')
    and not has_function_privilege('anon', media_rpc, 'execute'), 'Unexpected media RPC grants';

  assert exists (
    select from storage.buckets where id = 'videos' and name = 'videos'
      and file_size_limit = 104857600
      and allowed_mime_types = array['video/mp4', 'video/webm', 'video/quicktime']
  ), 'Expected a 100 MiB video bucket for MP4, WebM and QuickTime';
  assert exists (
    select from storage.buckets where id = 'photos' and name = 'photos'
      and file_size_limit = 15728640 and allowed_mime_types = array['image/jpeg']
  ), 'Expected a 15 MiB photo bucket for JPEG';

  insert into auth.users (id) values (player), (teammate), (rival), (judge), (second_judge);
  insert into public.settings (settings_id, judge_pin) values (1, 'fixture-pin')
    on conflict (settings_id) do update set judge_pin = excluded.judge_pin;
  insert into public.teams (team_id, team_name, team_join_code) values
    (team, 'Red', 'fixture-red'), (other_team, 'Blue', 'fixture-blue');
  insert into public.items (item_id, item_name, item_points, item_type) values
    (physical, 'Coin', 1, 'IRL'), (photo, 'Leaf', 2, 'Photo'), (flexible, 'Bird', 3, 'Any'),
    (video, 'Dance', 4, 'Video'), (any_checkoff, 'Acorn', 5, 'Any'), (any_photo, 'Twig', 6, 'Any');

  begin
    update public.items set item_points = 99 where item_id = photo;
    raise exception 'Trusted role changed item points';
  exception when check_violation then null;
  end;
  begin
    insert into public.players (player_id, player_name, fk_team_id) values (teammate, 'Sam', null);
    raise exception 'Player created without a team';
  exception when not_null_violation then null;
  end;
  insert into public.players (player_id, player_name, fk_team_id) values (teammate, 'Sam', team);
  begin
    update public.players set fk_team_id = other_team where player_id = teammate;
    raise exception 'Trusted role moved a player to another team';
  exception when check_violation then null;
  end;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', second_judge::text, true);
  assert public.judge_login('fixture-pin');
  assert public.is_judge();
  perform set_config('request.jwt.claim.sub', judge::text, true);
  assert public.judge_login('fixture-pin');
  perform pg_temp.expect_denied($q$select join_team('fixture-red', 'Jo')$q$, judge);
  assert public.is_judge() and public.my_team_id() is null;
  update public.hunt set started_at = null where hunt_id = 1 and started_at is not null;
  assert (select started_at is null and ended_at is null and paused_at is null and paused_ms = 0
          from public.hunt where hunt_id = 1), 'Clock reset failed';
  perform pg_temp.expect_denied('update hunt set ended_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set started_at = now(), ended_at = now() where hunt_id = 1');

  perform set_config('request.jwt.claim.sub', player::text, true);
  assert not public.is_judge() and public.my_team_id() is null;
  assert not public.judge_login('wrong');
  perform public.join_team('fixture-red', 'Ada');
  perform pg_temp.expect_denied($q$select join_team('fixture-blue', 'Ada')$q$, player);
  begin
    assert not public.judge_login('fixture-pin'), 'Player became a judge';
  exception when insufficient_privilege or check_violation then null;
  end;
  assert public.my_team_id() = team and not public.is_judge();
  perform pg_temp.expect_denied('update items set item_points = 99 where item_id = $1', photo);
  perform pg_temp.expect_denied('select check_off_team_item($1)', physical);

  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.hunt set strategy_minutes = 0, started_at = now() where hunt_id = 1
    returning started_at into strict hunt_start;
  assert public.hunt_submissions_open();
  perform pg_temp.expect_denied('select check_off_team_item($1)', physical);
  begin
    perform public.replace_team_photo(photo, first_path, 'photo', hunt_start);
    raise exception 'Judge submitted a photo';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.expect_denied('update items set item_points = 99 where item_id = $1', photo);

  perform set_config('request.jwt.claim.sub', player::text, true);
  perform pg_temp.expect_denied($q$
    insert into submissions (fk_team_id, fk_item_id, fk_player_id, kind, submission_status)
    values (my_team_id(), $1, auth.uid(), 'checkoff', 'Submitted')
  $q$, physical);
  perform pg_temp.expect_denied('select check_off_team_item($1)', photo);
  perform pg_temp.expect_media_check(photo, clip, 'video', hunt_start);
  perform pg_temp.expect_media_check(physical, first_path, 'photo', hunt_start);
  perform pg_temp.expect_media_check(photo, other_team || '/leaf.jpg', 'photo', hunt_start);
  perform pg_temp.expect_media_check(flexible, first_path, 'photo', null, null, 'This capture belongs to an earlier hunt.');
  assert not exists (select from public.replace_team_photo(flexible, first_path, 'photo', hunt_start));
  select * into strict prior from public.submissions where fk_item_id = flexible;
  assert prior.revision is not null;
  perform pg_temp.expect_media_check(flexible, next_path, 'photo', hunt_start);
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', flexible, null);

  perform set_config('request.jwt.claim.sub', teammate::text, true);
  select * into strict cleanup from public.replace_team_photo(flexible, next_path, 'photo', hunt_start, prior.revision);
  assert cleanup.previous_kind = 'photo' and cleanup.previous_path = first_path;
  perform set_config('request.jwt.claim.sub', player::text, true);
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', flexible, prior.revision);
  perform pg_temp.expect_media_check(flexible, clip, 'video', hunt_start, prior.revision,
    'This submission changed. Please try again.');
  select * into strict entry from public.submissions where fk_item_id = flexible;
  assert entry.revision <> prior.revision and entry.fk_player_id = teammate
    and entry.kind = 'photo' and entry.media_path = next_path;

  for replacement in
    select * from (values
      ('video'::public.submission_kind, clip),
      ('checkoff', null),
      ('photo', first_path),
      ('checkoff', null),
      ('video', clip),
      ('photo', next_path)
    ) as switches(kind, path)
  loop
    prior := entry;
    if replacement.kind = 'checkoff' then
      select * into strict cleanup from public.check_off_team_item(flexible, prior.revision);
    elsif prior.kind = 'checkoff' then
      assert not exists (select from public.replace_team_photo(
        flexible, replacement.path, replacement.kind, hunt_start, prior.revision));
    else
      select * into strict cleanup from public.replace_team_photo(
        flexible, replacement.path, replacement.kind, hunt_start, prior.revision);
    end if;
    if prior.kind <> 'checkoff' then
      assert cleanup.previous_kind = prior.kind and cleanup.previous_path = prior.media_path;
    end if;
    select * into strict entry from public.submissions where fk_item_id = flexible;
    assert entry.revision <> prior.revision and entry.kind = replacement.kind
      and entry.media_path is not distinct from replacement.path
      and entry.fk_player_id = player and entry.submission_status = 'Submitted';
  end loop;

  delete from public.submissions where fk_item_id = flexible;
  assert found, 'Player could not clear a submission';
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', flexible, entry.revision);
  perform pg_temp.expect_media_check(flexible, clip, 'video', hunt_start, entry.revision);
  assert not exists (select from public.replace_team_photo(flexible, clip, 'video', hunt_start));
  select * into strict entry from public.submissions where fk_item_id = flexible;
  assert entry.fk_team_id = team and entry.fk_player_id = player
    and entry.kind = 'video' and entry.media_path = clip
    and entry.submission_status = 'Submitted' and entry.fk_last_judge_id is null;
  begin
    update public.submissions set submission_status = 'Rejected', rejection_reason = 'Player decision'
      where submission_id = entry.submission_id;
    assert not found, 'Player reviewed a submission';
  exception when insufficient_privilege then null;
  end;
  assert not exists (select from public.check_off_team_item(physical));
  assert exists (select from public.submissions where fk_item_id = physical
    and kind = 'checkoff' and media_path is null and submission_status = 'Submitted');
  perform pg_temp.expect_check('select check_off_team_item($1)', physical, null);
  select * into strict prior from public.submissions where fk_item_id = physical;
  perform pg_temp.expect_media_check(physical, first_path, 'photo', hunt_start, prior.revision);
  perform pg_temp.expect_media_check(physical, clip, 'video', hunt_start, prior.revision);
  assert not exists (select from public.replace_team_photo(video, team || '/dance.mp4', 'video', hunt_start));
  select * into strict prior from public.submissions where fk_item_id = video;
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', video, prior.revision);
  perform pg_temp.expect_media_check(video, first_path, 'photo', hunt_start, prior.revision);
  assert not exists (select from public.replace_team_photo(photo, first_path, 'photo', hunt_start));
  select revision into strict photo_revision from public.submissions where fk_item_id = photo;
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', photo, photo_revision);
  perform pg_temp.expect_media_check(photo, clip, 'video', hunt_start, photo_revision);
  perform public.check_off_team_item(any_checkoff);
  perform public.replace_team_photo(any_photo, team || '/twig.jpg', 'photo', hunt_start);
  assert (select count(*) = 6 from public.submissions where fk_team_id = team
          and submission_status = 'Submitted' and fk_last_judge_id is null);
  assert not exists (select from public.irl_receipts where fk_team_id = team);

  perform set_config('request.jwt.claim.sub', rival::text, true);
  perform pg_temp.expect_denied('select check_off_team_item($1)', physical);
  assert not exists (select from public.submissions where fk_team_id = team);
  perform public.join_team('fixture-blue', 'Bea');
  assert public.my_team_id() = other_team;
  assert not exists (select from public.submissions where fk_team_id = team);
  delete from public.submissions where fk_team_id = team;
  assert not found, 'Rival cleared a Red submission';

  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.hunt set paused_at = now() where hunt_id = 1;
  assert not public.hunt_submissions_open();
  perform set_config('request.jwt.claim.sub', player::text, true);
  perform pg_temp.expect_denied('delete from submissions where fk_item_id = $1', physical);
  perform pg_temp.expect_media_check(photo, next_path, 'photo', hunt_start, photo_revision, 'Submissions are not open');
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', flexible, entry.revision);

  perform set_config('request.jwt.claim.sub', judge::text, true);
  perform pg_temp.expect_denied('update submissions set media_path = $2 where submission_id = $1', entry.submission_id, next_path);
  perform pg_temp.expect_denied('update submissions set fk_last_judge_id = auth.uid() where submission_id = $1', entry.submission_id);
  perform pg_temp.expect_denied($q$update submissions set submission_status = 'Approved' where submission_id = $1$q$,
    entry.submission_id);
  for prior in select * from public.submissions where fk_team_id = team loop
    perform pg_temp.check_decisions(prior, judge, second_judge);
  end loop;
  perform pg_temp.check_optional_reason(photo);

  update public.submissions set submission_status = 'Rejected', rejection_reason = 'Show a teammate.'
    where fk_item_id = photo and submission_status = 'Submitted' and media_path = first_path
    returning revision into reviewed_revision;
  assert found, 'Judge could not review while paused';
  assert reviewed_revision <> photo_revision;
  update public.hunt set paused_at = null where hunt_id = 1;
  assert public.hunt_submissions_open();

  perform set_config('request.jwt.claim.sub', rival::text, true);
  assert not exists (select from public.submissions where fk_item_id = photo), 'Rival saw the rejection';
  perform set_config('request.jwt.claim.sub', player::text, true);
  update public.submissions set rejection_reason = 'Player edit' where fk_item_id = photo;
  assert not found, 'Player changed the rejection reason';
  assert (select rejection_reason = 'Show a teammate.' and revision = reviewed_revision
          from public.submissions where fk_item_id = photo), 'Team could not read the original rejection';
  update public.submissions set submission_status = 'Submitted' where fk_item_id = photo;
  assert not found, 'Player directly reversed a rejection';
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', flexible, entry.revision);
  perform pg_temp.expect_media_check(photo, next_path, 'photo', hunt_start, photo_revision);
  select * into strict cleanup from public.replace_team_photo(photo, next_path, 'photo', hunt_start, reviewed_revision);
  assert cleanup.previous_kind = 'photo' and cleanup.previous_path = first_path;
  assert exists (select from public.submissions where fk_item_id = photo
    and submission_status = 'Submitted' and fk_last_judge_id is null and media_path = next_path
    and rejection_reason is null and revision <> reviewed_revision);
  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.submissions set submission_status = 'Rejected'
    where fk_item_id = photo and revision = reviewed_revision;
  assert not found, 'Stale rejection changed replacement media';
  update public.submissions set submission_status = 'Rejected', rejection_reason = 'Bring the item back.'
    where fk_item_id = physical
    returning revision into strict reviewed_revision;
  perform set_config('request.jwt.claim.sub', player::text, true);
  perform public.check_off_team_item(physical, reviewed_revision);
  assert exists (select from public.submissions where fk_item_id = physical and kind = 'checkoff'
    and submission_status = 'Submitted' and fk_last_judge_id is null and rejection_reason is null
    and revision <> reviewed_revision);
  delete from public.submissions where fk_item_id = any_checkoff;
  assert found, 'Player could not clear a restored checkoff';

  perform set_config('request.jwt.claim.sub', judge::text, true);
  update public.submissions set submission_status = 'Rejected'
    where fk_item_id = physical and revision = reviewed_revision;
  assert not found, 'Stale rejection changed a replacement checkoff';
  perform set_config('test.upload_item_id', video::text, true);
  perform set_config('test.checkoff_id', physical::text, true);
  perform set_config('test.empty_item_id', any_checkoff::text, true);
  perform set_config('test.judge', judge::text, true);
  perform set_config('test.second_judge', second_judge::text, true);
end;
$$;

-- The clock trigger stamps each start with statement_timestamp(), so restart in a separate statement.
do $$
declare
  prior public.submissions%rowtype;
  entry public.submissions%rowtype;
  old_start timestamptz;
  new_start timestamptz;
  new_path text;
  cleanup record;
begin
  select * into strict prior from public.submissions where fk_item_id = current_setting('test.upload_item_id')::uuid;
  select started_at into strict old_start from public.hunt_state();
  update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = old_start;
  update public.hunt set started_at = null where hunt_id = 1;
  update public.hunt set started_at = 'epoch' where hunt_id = 1;
  select started_at into strict new_start from public.hunt_state();
  assert new_start = statement_timestamp() and new_start <> old_start and public.hunt_submissions_open(),
    'Expected a new active hunt';
  update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = old_start and ended_at is null;
  assert not found, 'Stale confirmation ended a new hunt';

  perform set_config('request.jwt.claim.sub', prior.fk_player_id::text, true);
  perform pg_temp.expect_media_check(prior.fk_item_id, prior.fk_team_id || '/late.mp4', 'video',
    old_start, prior.revision, 'This capture belongs to an earlier hunt.');
  select * into strict entry from public.submissions where submission_id = prior.submission_id;
  assert entry is not distinct from prior, 'Late upload changed the original submission';

  new_path := prior.fk_team_id || '/fresh.mp4';
  select * into strict cleanup from public.replace_team_photo(
    p_item_id => prior.fk_item_id, p_media_path => new_path, p_kind => 'video',
    p_expected_started_at => new_start, p_expected_revision => prior.revision);
  assert cleanup.previous_kind = prior.kind and cleanup.previous_path = prior.media_path;
  select * into strict entry from public.submissions where submission_id = prior.submission_id;
  assert entry.revision <> prior.revision and entry.kind = 'video' and entry.media_path = new_path
    and entry.submission_status = 'Submitted' and entry.fk_last_judge_id is null;
end;
$$;

do $$
declare
  judge uuid := current_setting('test.judge')::uuid;
  second_judge uuid := current_setting('test.second_judge')::uuid;
  video public.submissions%rowtype;
  checkoff public.submissions%rowtype;
  running public.hunt%rowtype;
  finished public.hunt%rowtype;
begin
  select * into strict video from public.submissions where fk_item_id = current_setting('test.upload_item_id')::uuid;
  select * into strict checkoff from public.submissions where fk_item_id = current_setting('test.checkoff_id')::uuid;
  select * into strict running from public.hunt;
  assert public.hunt_submissions_open();
  insert into storage.objects (bucket_id, name) values
    ('photos', video.fk_team_id || '/early.jpg'), ('videos', video.fk_team_id || '/early.mp4');
  update public.hunt set ended_at = 'epoch' where hunt_id = 1;
  assert not found, 'Player ended the hunt';

  perform set_config('request.jwt.claim.sub', judge::text, true);
  perform pg_temp.expect_denied('update hunt set started_at = null, ended_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied($q$update hunt set started_at = 'epoch', ended_at = now() where hunt_id = 1$q$);
  perform pg_temp.expect_denied('update hunt set active_minutes = active_minutes + 1, ended_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set paused_ms = 1234, ended_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set paused_at = now(), ended_at = now() where hunt_id = 1');
  update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = running.started_at and ended_at is null
    returning * into strict finished;
  assert finished.ended_at = statement_timestamp() and not public.hunt_submissions_open();
  assert to_jsonb(finished) - 'ended_at' = to_jsonb(running) - 'ended_at', 'End changed the running clock';
  update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = running.started_at and ended_at is null;
  assert not found, 'A second confirmation ended the hunt again';
  perform pg_temp.expect_denied('update hunt set ended_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set ended_at = null where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set paused_at = now() where hunt_id = 1');
  perform pg_temp.expect_denied('update hunt set strategy_minutes = 42 where hunt_id = 1');

  perform set_config('request.jwt.claim.sub', video.fk_player_id::text, true);
  assert (select ended_at = finished.ended_at and started_at = running.started_at from public.hunt_state());
  perform pg_temp.expect_denied($q$insert into storage.objects (bucket_id, name) values ('photos', $1 || '/late.jpg')$q$,
    video.fk_team_id);
  perform pg_temp.expect_denied($q$insert into storage.objects (bucket_id, name) values ('videos', $1 || '/late.mp4')$q$,
    video.fk_team_id);
  perform pg_temp.expect_media_check(video.fk_item_id, video.fk_team_id || '/late.mp4', 'video',
    running.started_at, video.revision, 'Submissions are not open');
  perform pg_temp.expect_check('select check_off_team_item($1)', current_setting('test.empty_item_id')::uuid, null);
  perform pg_temp.expect_check('select check_off_team_item($1, $2)', checkoff.fk_item_id, checkoff.revision);
  perform pg_temp.expect_denied('delete from submissions where submission_id = $1', video.submission_id);
  assert (select s = video from public.submissions s where submission_id = video.submission_id);
  assert (select s = checkoff from public.submissions s where submission_id = checkoff.submission_id);
  perform pg_temp.check_decisions(video, judge, second_judge);
  perform pg_temp.check_decisions(checkoff, judge, second_judge);
end;
$$;

-- Two minutes of completed pauses put the original deadline at the start of active play.
reset role;
do $$
declare
  phase record;
  saved_start timestamptz;
begin
  for phase in select * from (values
    ('planning', 120, null), ('active', 180, null), ('grace', 240, null),
    ('paused past deadline', 600, 420), ('finished', 300, null)
  ) as phases(name, age_seconds, pause_age_seconds) loop
    alter table public.hunt disable trigger hunt_guard_clock;
    update public.hunt set strategy_minutes = 1, active_minutes = 1, grace_minutes = 1, paused_ms = 120000,
      started_at = statement_timestamp() - phase.age_seconds * interval '1 second',
      paused_at = statement_timestamp() - phase.pause_age_seconds * interval '1 second', ended_at = null
      where hunt_id = 1 returning started_at into strict saved_start;
    alter table public.hunt enable trigger hunt_guard_clock;

    set local role authenticated;
    assert public.is_judge() and public.hunt_submissions_open() = (phase.name = 'active'), phase.name;
    if phase.name = 'finished' then
      perform pg_temp.expect_denied('update hunt set ended_at = now() where hunt_id = 1');
      perform pg_temp.expect_denied('update hunt set paused_at = now() where hunt_id = 1');
    else
      begin
        update public.hunt set started_at = null where hunt_id = 1 and started_at = saved_start;
        raise exception 'Reset succeeded during %', phase.name;
      exception when check_violation then
        assert sqlerrm = 'End the hunt or wait for it to finish before resetting the clock.', sqlerrm;
      end;
      if phase.pause_age_seconds is not null then
        perform pg_temp.expect_denied('update hunt set paused_at = null, ended_at = now() where hunt_id = 1');
      end if;
      update public.hunt set ended_at = 'epoch' where hunt_id = 1 and started_at = saved_start and ended_at is null;
      assert found and not public.hunt_submissions_open(), phase.name;
      assert (select started_at = saved_start and ended_at = statement_timestamp() and paused_at is null
              and paused_ms = 120000 from public.hunt_state()), phase.name;
    end if;
    update public.hunt set started_at = null where hunt_id = 1 and started_at = saved_start;
    assert found and (select started_at is null and ended_at is null and paused_at is null and paused_ms = 0
                      from public.hunt_state()), 'Clock did not clear after the hunt';
    update public.hunt set strategy_minutes = 0, active_minutes = 12, grace_minutes = 0, started_at = 'epoch'
      where hunt_id = 1 and started_at is null and strategy_minutes = 1 and active_minutes = 1 and grace_minutes = 1;
    assert found and public.hunt_submissions_open() and (select started_at = statement_timestamp()
      and strategy_minutes = 0 and active_minutes = 12 and grace_minutes = 0 from public.hunt_state()),
      'Start did not apply the selected timing';
    reset role;
  end loop;
end;
$$;

rollback;
