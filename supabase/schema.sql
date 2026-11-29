-- schema.sql
-- Sets up Supabase for Song Importer. Run it once in the Supabase dashboard:
-- SQL Editor > New query > paste this file > Run. Safe to run again.
--
-- What it creates:
--   1. The "songs" table: one row per song per person, used by sync to know
--      what was added, edited, or deleted on each PC.
--   2. Rules so each person can only see and change their own rows.
--   3. The private "songs" storage bucket and its rules (each person can only
--      use the folder named after their own user id).

-- 1. The songs table
create table if not exists public.songs (
  user_id     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  file_name   text        not null,
  storage_key text        not null,
  hash        text,
  size        bigint,
  deleted     boolean     not null default false,
  updated_at  timestamptz not null default now(),
  primary key (user_id, file_name)
);

-- 2. Only you can read and write your own rows
alter table public.songs enable row level security;

drop policy if exists "Own songs" on public.songs;
create policy "Own songs" on public.songs for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Newer Supabase projects don't let signed-in users touch new tables until
-- they are allowed to. The policy above still limits them to their own rows.
grant select, insert, update, delete on public.songs to authenticated;

-- 3. The storage bucket and its rules
insert into storage.buckets (id, name, public)
values ('songs', 'songs', false)
on conflict (id) do nothing;

drop policy if exists "Read own songs" on storage.objects;
create policy "Read own songs" on storage.objects for select to authenticated
  using (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Upload own songs" on storage.objects;
create policy "Upload own songs" on storage.objects for insert to authenticated
  with check (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Update own songs" on storage.objects;
create policy "Update own songs" on storage.objects for update to authenticated
  using (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Delete own songs" on storage.objects;
create policy "Delete own songs" on storage.objects for delete to authenticated
  using (bucket_id = 'songs' and (storage.foldername(name))[1] = (select auth.uid())::text);
