create type public."Item Status" as enum ('Not Started', 'Submitted', 'Approved', 'Rejected');

create table public.teams (
  team_id uuid primary key default gen_random_uuid(),
  team_name text not null,
  team_join_code text not null check (btrim(team_join_code) <> ''),
  created_at timestamptz not null default now()
);

create unique index teams_join_code_key on public.teams (upper(btrim(team_join_code)));

create table public.players (
  player_id uuid primary key default auth.uid() references auth.users (id),
  player_name text not null check (char_length(player_name) between 1 and 40),
  fk_team_id uuid constraint users_fk_team_id_fkey references public.teams (team_id)
);

create table public.judges (
  judge_id uuid primary key default auth.uid() references auth.users (id),
  judge_name text
);

create table public.settings (
  settings_id smallint primary key default 1 check (settings_id = 1),
  judge_pin text not null check (btrim(judge_pin) <> '')
);

create table public.items (
  item_id uuid primary key default gen_random_uuid(),
  item_name text not null,
  item_points integer not null,
  sort_by integer not null default 0
);

create table public.submissions (
  submission_id uuid primary key default gen_random_uuid(),
  fk_team_id uuid references public.teams (team_id),
  fk_item_id uuid references public.items (item_id),
  fk_player_id uuid not null references public.players (player_id),
  fk_last_judge_id uuid references public.judges (judge_id),
  photo_path text check (photo_path like fk_team_id::text || '/_%'),
  submission_status public."Item Status" default 'Not Started',
  created_at timestamptz not null default now(),
  last_modified timestamptz default now(),
  unique (fk_team_id, fk_item_id)
);

alter table public.teams enable row level security;
alter table public.players enable row level security;
alter table public.judges enable row level security;
alter table public.settings enable row level security;
alter table public.items enable row level security;
alter table public.submissions enable row level security;

revoke all on public.teams, public.players, public.judges, public.settings,
  public.items, public.submissions from public, anon, authenticated;

grant select (team_id, team_name) on public.teams to authenticated;
grant select (judge_id) on public.judges to authenticated;
grant select on public.players, public.items to authenticated;
grant select, delete,
  insert (fk_team_id, fk_item_id, fk_player_id, fk_last_judge_id, photo_path, submission_status, last_modified),
  update (fk_player_id, fk_last_judge_id, photo_path, submission_status, last_modified)
  on public.submissions to authenticated;

-- Look up the caller's team outside the players policy that uses this function.
create function public.my_team_id() returns uuid
language sql stable security definer
set search_path = ''
as $$
  select fk_team_id from public.players where player_id = auth.uid();
$$;

create function public.is_judge() returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select exists (select 1 from public.judges where judge_id = auth.uid());
$$;

create function public.is_member() returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select public.my_team_id() is not null or public.is_judge();
$$;

create function public.join_team(p_code text, p_player_name text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_team_id uuid;
begin
  select team_id into v_team_id
  from public.teams
  where upper(btrim(team_join_code)) = upper(btrim(p_code));

  if auth.uid() is null or v_team_id is null or p_player_name is null then
    raise exception 'A player name and valid team code are required' using errcode = '23514';
  end if;

  insert into public.players as p (player_id, player_name, fk_team_id)
  values (auth.uid(), btrim(p_player_name), v_team_id)
  on conflict (player_id) do update
    set player_name = excluded.player_name, fk_team_id = excluded.fk_team_id
    where p.fk_team_id is null or p.fk_team_id = excluded.fk_team_id;

  if not found then
    raise exception 'Leave your team before joining another' using errcode = '23514';
  end if;
end;
$$;

create function public.judge_login(p_pin text) returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.settings where settings_id = 1 and judge_pin = btrim(p_pin)
  ) then
    return false;
  end if;

  insert into public.judges (judge_id) values (auth.uid()) on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.my_team_id(), public.is_judge(), public.is_member(),
  public.join_team(text, text), public.judge_login(text) from public, anon;
grant execute on function public.my_team_id(), public.is_judge(), public.is_member(),
  public.join_team(text, text), public.judge_login(text) to authenticated;

-- The client loads items immediately after anonymous sign-in, before team selection.
create policy "read items" on public.items for select to authenticated using (true);

create policy "read own judge profile" on public.judges for select to authenticated
using (judge_id = auth.uid());

create policy "read teams" on public.teams for select to authenticated
using (team_id = public.my_team_id() or public.is_judge());

create policy "read players" on public.players for select to authenticated
using (player_id = auth.uid() or fk_team_id = public.my_team_id() or public.is_judge());

create policy "read submissions" on public.submissions for select to authenticated
using (fk_team_id = public.my_team_id() or public.is_judge());

create policy "submit team item" on public.submissions for insert to authenticated
with check (
  fk_team_id = public.my_team_id() and fk_player_id = auth.uid()
  and fk_item_id is not null and fk_last_judge_id is null and submission_status = 'Submitted'
);

create policy "replace team submission" on public.submissions for update to authenticated
using (fk_team_id = public.my_team_id())
with check (
  fk_team_id = public.my_team_id() and fk_player_id = auth.uid()
  and fk_last_judge_id is null and submission_status = 'Submitted'
);

create policy "review submission" on public.submissions for update to authenticated
using (public.is_judge())
with check (
  public.is_judge() and fk_last_judge_id = auth.uid() and submission_status in ('Approved', 'Rejected')
);

create policy "clear team submission" on public.submissions for delete to authenticated
using (fk_team_id = public.my_team_id() and submission_status <> 'Approved');

-- Keep approved rows visible to the replacement RPCs' SELECT FOR UPDATE.
-- Hiding a row there would make the RPC retry its conflicting insert forever.
create function public.guard_submission_edit() returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if new.submission_status = 'Submitted' then
    if old.submission_status = 'Approved' then
      raise exception 'That item was already accepted.' using errcode = '23514';
    end if;
  elsif new.photo_path is distinct from old.photo_path
     or new.fk_player_id is distinct from old.fk_player_id then
    raise exception 'A review must preserve the submission' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_submission_edit() from public, anon, authenticated;
create trigger submissions_guard_edit before update on public.submissions
for each row execute function public.guard_submission_edit();

alter publication supabase_realtime add table public.submissions;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 15728640, array['image/jpeg']);

create policy "read team media" on storage.objects for select to authenticated
using (
  bucket_id in ('photos', 'videos')
  and (storage.foldername(name))[1] = public.my_team_id()::text
);

-- Cleanup runs after the submission changes, even if the clock has since closed.
create policy "remove unused team media" on storage.objects for delete to authenticated
using (
  bucket_id in ('photos', 'videos')
  and (storage.foldername(name))[1] = public.my_team_id()::text
  and not exists (select 1 from public.submissions s where s.photo_path = storage.objects.name)
);
