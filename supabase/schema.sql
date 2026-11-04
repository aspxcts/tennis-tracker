begin;

create table if not exists public.tracker_allowed_users (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table if not exists public.tracker_workspaces (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
create table if not exists public.tracker_records (
  owner_id uuid not null references auth.users(id) on delete cascade,
  collection text not null,
  record_id text not null,
  data jsonb,
  revision bigint not null,
  primary key (owner_id, collection, record_id),
  check (length(collection) between 1 and 100),
  check (length(record_id) between 1 and 500)
);
create index if not exists tracker_records_changes
  on public.tracker_records(owner_id, revision);

alter table public.tracker_allowed_users enable row level security;
alter table public.tracker_workspaces enable row level security;
alter table public.tracker_records enable row level security;

revoke all on public.tracker_allowed_users, public.tracker_workspaces,
  public.tracker_records from anon, authenticated;

-- Only these owner-scoped functions expose application data. Table writes and
-- account approval remain administrative operations, never browser privileges.
create or replace function public.tracker_pull(p_since bigint default 0)
returns jsonb language sql stable security definer
set search_path = ''
as $$
  select case
    when auth.uid() is null or not exists (
      select 1 from public.tracker_allowed_users where user_id = auth.uid()
    ) then jsonb_build_object('error', 'Account is not approved for this app.')
    when p_since is null or p_since < 0 or p_since > coalesce((
      select revision from public.tracker_workspaces where owner_id = auth.uid()
    ), 0) then jsonb_build_object('error', 'Invalid sync cursor. Restore from a full cloud download.')
    else jsonb_build_object(
      'revision', coalesce((
        select revision from public.tracker_workspaces where owner_id = auth.uid()
      ), 0),
      'records', coalesce((
        select jsonb_agg(jsonb_build_object(
          'collection', collection, 'id', record_id, 'data', data
        ) order by collection, record_id)
        from public.tracker_records
        where owner_id = auth.uid() and revision > p_since
      ), '[]'::jsonb)
    )
  end
$$;

create or replace function public.tracker_push(p_revision bigint, p_changes jsonb)
returns jsonb language plpgsql security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_revision bigint;
  v_change jsonb;
begin
  if v_owner is null or not exists (
    select 1 from public.tracker_allowed_users where user_id = v_owner
  ) then
    raise exception 'Account is not approved for this app.' using errcode = '42501';
  end if;
  if p_revision is null or p_revision < 0
    or p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'Invalid sync request.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_changes) > 5000 or octet_length(p_changes::text) > 52428800 then
    raise exception 'Sync request exceeds the supported batch size.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner::text, 0));
  insert into public.tracker_workspaces(owner_id) values (v_owner) on conflict do nothing;
  select revision into v_revision from public.tracker_workspaces where owner_id = v_owner for update;
  if p_revision <> v_revision then
    return jsonb_build_object('conflict', true, 'revision', v_revision);
  end if;
  if jsonb_array_length(p_changes) = 0 then
    return jsonb_build_object('revision', v_revision);
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_changes) x
    group by x->>'collection', x->>'id' having count(*) > 1
  ) then
    raise exception 'Duplicate record keys in sync request.' using errcode = '22023';
  end if;
  v_revision := v_revision + 1;
  for v_change in select value from jsonb_array_elements(p_changes)
  loop
    if jsonb_typeof(v_change) <> 'object'
      or jsonb_typeof(v_change->'collection') is distinct from 'string'
      or jsonb_typeof(v_change->'id') is distinct from 'string'
      or not (v_change ? 'data')
      or length(v_change->>'collection') not between 1 and 100
      or length(v_change->>'id') not between 1 and 500 then
      raise exception 'Invalid record in sync request.' using errcode = '22023';
    end if;
    insert into public.tracker_records(owner_id, collection, record_id, data, revision)
    values (v_owner, v_change->>'collection', v_change->>'id',
      nullif(v_change->'data', 'null'::jsonb), v_revision)
    on conflict (owner_id, collection, record_id)
    do update set data = excluded.data, revision = excluded.revision;
  end loop;
  update public.tracker_workspaces set revision = v_revision where owner_id = v_owner;
  return jsonb_build_object('revision', v_revision);
end
$$;

revoke all on function public.tracker_pull(bigint) from public, anon;
revoke all on function public.tracker_push(bigint, jsonb) from public, anon;
grant execute on function public.tracker_pull(bigint) to authenticated;
grant execute on function public.tracker_push(bigint, jsonb) to authenticated;

commit;
