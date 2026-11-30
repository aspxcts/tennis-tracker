-- App-update inbox and publish log. Run once in the Supabase SQL editor, after schema.sql.
-- The coach uploads a file here; the request-publish Edge Function (service role) takes it from there.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-inbox', 'app-inbox', false, 31457280, array['application/gzip', 'application/x-gzip', 'application/octet-stream'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The allowlist table is closed to browser roles, so the policy asks through a function that only
-- answers "is the signed-in account approved?".
create or replace function public.tracker_is_approved() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.tracker_allowed_users where user_id = (select auth.uid())) $$;
revoke all on function public.tracker_is_approved() from public, anon;
grant execute on function public.tracker_is_approved() to authenticated;

-- Approved accounts may add files to their own folder. There are deliberately no select, update
-- or delete policies: the browser can never read back, replace or remove an upload.
drop policy if exists "approved users add to their own inbox folder" on storage.objects;
create policy "approved users add to their own inbox folder" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'app-inbox'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.tracker_is_approved()
  );

-- Used by the Edge Function to limit how often a publish can be requested. No client access.
create table if not exists public.tracker_publish_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null unique,
  path text not null,
  requested_at timestamptz not null default now()
);
alter table public.tracker_publish_log enable row level security;
revoke all on public.tracker_publish_log from anon, authenticated;
create index if not exists tracker_publish_log_recent on public.tracker_publish_log (user_id, requested_at desc);

-- This project does not expose new tables automatically, so the Edge Function's service role
-- is granted exactly what it uses: reading the allowlist, and reading and writing the log.
grant select on public.tracker_allowed_users to service_role;
grant select, insert on public.tracker_publish_log to service_role;
