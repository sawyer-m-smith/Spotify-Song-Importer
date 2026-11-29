-- friends.sql
-- Friends and shared collections. Run this once in the Supabase SQL Editor,
-- after schema.sql. Safe to run again.
--
--   profiles            - your name, your friend code, and your Spotify id
--   friendships         - who is friends with whom (or waiting to be)
--   collections         - shared collections, like "Car Music"
--   collection_members  - who is in each collection
--   collection_songs    - the songs in each collection
--   storage bucket "shared" - the mp3s, in a folder per collection
--
-- People can only see their own friends and the collections they are in.
-- Anything that needs to look at someone else (adding a friend by code,
-- checking Spotify follows) goes through the functions at the bottom, which
-- check the rules themselves and only return what's needed.

-- 1. Profiles
create table if not exists public.profiles (
  user_id      uuid primary key default auth.uid() references auth.users on delete cascade,
  display_name text not null default '',
  friend_code  text not null unique
               default upper(substr(md5(random()::text), 1, 4) || '-' || substr(md5(random()::text), 1, 4)),
  spotify_id   text unique,
  updated_at   timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "Own profile" on public.profiles;
create policy "Own profile" on public.profiles for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
grant select, insert, update on public.profiles to authenticated;

-- 2. Friendships: one row per pair, smaller id first
create table if not exists public.friendships (
  user_a       uuid not null references auth.users on delete cascade,
  user_b       uuid not null references auth.users on delete cascade,
  requested_by uuid not null,
  status       text not null check (status in ('pending', 'accepted')),
  source       text not null check (source in ('code', 'spotify')),
  created_at   timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
alter table public.friendships enable row level security;
drop policy if exists "See own friendships" on public.friendships;
create policy "See own friendships" on public.friendships for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));
drop policy if exists "Remove own friendships" on public.friendships;
create policy "Remove own friendships" on public.friendships for delete to authenticated
  using ((select auth.uid()) in (user_a, user_b));
grant select, delete on public.friendships to authenticated;

-- 3. Shared collections
create table if not exists public.collections (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(name) between 1 and 60),
  owner      uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.collection_members (
  collection_id uuid not null references public.collections on delete cascade,
  user_id       uuid not null references auth.users on delete cascade,
  primary key (collection_id, user_id)
);
create table if not exists public.collection_songs (
  collection_id uuid not null references public.collections on delete cascade,
  file_name     text not null,
  storage_key   text not null,
  hash          text not null,
  size          bigint,
  added_by      uuid not null default auth.uid(),
  deleted       boolean not null default false,
  updated_at    timestamptz not null default now(),
  primary key (collection_id, file_name)
);

-- "Am I in this collection?" Used by the rules below.
create or replace function public.is_collection_member(cid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from collection_members where collection_id = cid and user_id = auth.uid());
$$;

create or replace function public.are_friends(x uuid, y uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from friendships
                 where user_a = least(x, y) and user_b = greatest(x, y) and status = 'accepted');
$$;

alter table public.collections enable row level security;
drop policy if exists "See my collections" on public.collections;
create policy "See my collections" on public.collections for select to authenticated
  using (public.is_collection_member(id));
drop policy if exists "Rename my collections" on public.collections;
create policy "Rename my collections" on public.collections for update to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
drop policy if exists "Delete my collections" on public.collections;
create policy "Delete my collections" on public.collections for delete to authenticated
  using (owner = (select auth.uid()));
grant select, update, delete on public.collections to authenticated;

alter table public.collection_members enable row level security;
drop policy if exists "See members" on public.collection_members;
create policy "See members" on public.collection_members for select to authenticated
  using (public.is_collection_member(collection_id));
drop policy if exists "Leave a collection" on public.collection_members;
create policy "Leave a collection" on public.collection_members for delete to authenticated
  using (user_id = (select auth.uid()));
grant select, delete on public.collection_members to authenticated;

alter table public.collection_songs enable row level security;
drop policy if exists "Members share songs" on public.collection_songs;
create policy "Members share songs" on public.collection_songs for all to authenticated
  using (public.is_collection_member(collection_id))
  with check (public.is_collection_member(collection_id));
grant select, insert, update, delete on public.collection_songs to authenticated;

-- 4. The "shared" storage bucket: files live in <collection id>/<name>
insert into storage.buckets (id, name, public)
values ('shared', 'shared', false)
on conflict (id) do nothing;

create or replace function public.member_of_folder(object_name text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare cid uuid;
begin
  begin
    cid := split_part(object_name, '/', 1)::uuid;
  exception when others then
    return false;
  end;
  return public.is_collection_member(cid);
end;
$$;

drop policy if exists "Read shared songs" on storage.objects;
create policy "Read shared songs" on storage.objects for select to authenticated
  using (bucket_id = 'shared' and public.member_of_folder(name));
drop policy if exists "Upload shared songs" on storage.objects;
create policy "Upload shared songs" on storage.objects for insert to authenticated
  with check (bucket_id = 'shared' and public.member_of_folder(name));
drop policy if exists "Update shared songs" on storage.objects;
create policy "Update shared songs" on storage.objects for update to authenticated
  using (bucket_id = 'shared' and public.member_of_folder(name));
drop policy if exists "Delete shared songs" on storage.objects;
create policy "Delete shared songs" on storage.objects for delete to authenticated
  using (bucket_id = 'shared' and public.member_of_folder(name));

-- 5. Functions the app calls

-- Your friends, people waiting on you, and people you're waiting on.
create or replace function public.my_friends()
returns table (user_id uuid, display_name text, status text, requested_by uuid, source text)
language sql stable security definer set search_path = public as $$
  select case when f.user_a = auth.uid() then f.user_b else f.user_a end,
         coalesce(p.display_name, ''), f.status, f.requested_by, f.source
  from friendships f
  left join profiles p on p.user_id = case when f.user_a = auth.uid() then f.user_b else f.user_a end
  where auth.uid() in (f.user_a, f.user_b);
$$;

-- Adds a friend by their code. Sharing a code is the invite, so this makes
-- you friends straight away.
create or replace function public.add_friend_by_code(code text)
returns table (user_id uuid, display_name text)
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); them profiles%rowtype;
begin
  if me is null then raise exception 'Not signed in'; end if;
  select * into them from profiles where friend_code = upper(trim(code));
  if not found then raise exception 'No one has that friend code'; end if;
  if them.user_id = me then raise exception 'That is your own code'; end if;
  insert into friendships (user_a, user_b, requested_by, status, source)
  values (least(me, them.user_id), greatest(me, them.user_id), me, 'accepted', 'code')
  on conflict (user_a, user_b) do update set status = 'accepted';
  return query select them.user_id, them.display_name;
end;
$$;

-- Spotify ids of other app users you aren't friends with yet, so the app
-- can ask Spotify "do I follow this person?"
create or replace function public.spotify_candidates()
returns table (user_id uuid, spotify_id text)
language sql stable security definer set search_path = public as $$
  select p.user_id, p.spotify_id from profiles p
  where p.spotify_id is not null and p.user_id <> auth.uid()
    and not public.are_friends(p.user_id, auth.uid())
    and not exists (select 1 from friendships f
                    where f.user_a = least(p.user_id, auth.uid()) and f.user_b = greatest(p.user_id, auth.uid())
                      and f.requested_by = auth.uid());
$$;

-- Called when Spotify says you follow this person. If they already follow
-- you (they called this first), you become friends. Otherwise it waits for
-- them to follow you back.
create or replace function public.claim_spotify_follow(other uuid)
returns text language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); fr friendships%rowtype;
begin
  if me is null or other = me then raise exception 'Not allowed'; end if;
  if not exists (select 1 from profiles where user_id = other and spotify_id is not null) then
    raise exception 'Not allowed';
  end if;
  select * into fr from friendships where user_a = least(me, other) and user_b = greatest(me, other);
  if not found then
    insert into friendships (user_a, user_b, requested_by, status, source)
    values (least(me, other), greatest(me, other), me, 'pending', 'spotify');
    return 'pending';
  elsif fr.status = 'pending' and fr.requested_by <> me then
    update friendships set status = 'accepted' where user_a = fr.user_a and user_b = fr.user_b;
    return 'accepted';
  end if;
  return fr.status;
end;
$$;

-- Makes a collection with you in it, plus any friends you pick.
create or replace function public.create_collection(collection_name text, friend_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); cid uuid; f uuid;
begin
  if me is null then raise exception 'Not signed in'; end if;
  insert into collections (name, owner) values (trim(collection_name), me) returning id into cid;
  insert into collection_members values (cid, me);
  foreach f in array coalesce(friend_ids, '{}') loop
    if not public.are_friends(me, f) then raise exception 'You can only add friends'; end if;
    insert into collection_members values (cid, f) on conflict do nothing;
  end loop;
  return cid;
end;
$$;

-- Adds a friend to a collection you're in.
create or replace function public.add_collection_member(cid uuid, friend uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_collection_member(cid) then raise exception 'Not allowed'; end if;
  if not public.are_friends(auth.uid(), friend) then raise exception 'You can only add friends'; end if;
  insert into collection_members values (cid, friend) on conflict do nothing;
end;
$$;

-- Your collections, with the names of everyone in them.
create or replace function public.my_collections()
returns table (id uuid, name text, owner uuid, members jsonb)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.owner,
         (select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'display_name', coalesce(p.display_name, '')))
            from collection_members m left join profiles p on p.user_id = m.user_id
           where m.collection_id = c.id)
  from collections c
  where public.is_collection_member(c.id)
  order by c.created_at;
$$;

revoke execute on function public.my_friends, public.add_friend_by_code, public.spotify_candidates,
  public.claim_spotify_follow, public.create_collection, public.add_collection_member,
  public.my_collections, public.is_collection_member, public.are_friends, public.member_of_folder from public, anon;
grant execute on function public.my_friends, public.add_friend_by_code, public.spotify_candidates,
  public.claim_spotify_follow, public.create_collection, public.add_collection_member,
  public.my_collections, public.is_collection_member, public.are_friends, public.member_of_folder to authenticated;
