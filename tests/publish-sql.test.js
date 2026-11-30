import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const approved = "00000000-0000-0000-0000-0000000000a1";
const stranger = "00000000-0000-0000-0000-0000000000b2";
let db;

test.before(async () => {
  db = new PGlite();
  // Minimal stand-ins for the Supabase platform schemas the SQL builds on.
  await db.exec(`
    create schema auth;
    create table auth.users(id uuid primary key);
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
    insert into auth.users values ('${approved}'), ('${stranger}');
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as
      $$select (string_to_array(name, '/'))[1:cardinality(string_to_array(name, '/')) - 1]$$;
    grant usage on schema storage to authenticated;
    grant all on storage.objects to authenticated;
  `);
  await db.exec(await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await db.exec(`insert into public.tracker_allowed_users values ('${approved}')`);
  await db.exec(await readFile(new URL("../supabase/publish.sql", import.meta.url), "utf8"));
});
test.after(async () => { await db?.close(); });

async function asUser(id) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec("set role authenticated");
}
const upload = (user, name, bucket = "app-inbox") => db.query("insert into storage.objects(bucket_id, name) values ($1, $2)", [bucket, `${user}/${name}`]);

test("the inbox bucket is private, size-limited, and re-running the SQL changes nothing", async () => {
  await db.exec("reset role");
  await db.exec(await readFile(new URL("../supabase/publish.sql", import.meta.url), "utf8"));
  const { rows } = await db.query("select public, file_size_limit from storage.buckets where id = 'app-inbox'");
  assert.equal(rows[0].public, false);
  assert.ok(Number(rows[0].file_size_limit) <= 31457280);
  assert.equal((await db.query("select count(*)::int as n from pg_policies where tablename = 'objects'")).rows[0].n, 1);
});

test("an approved account can add to its own folder only", async () => {
  await asUser(approved);
  await upload(approved, "request.html.gz");
  await assert.rejects(() => upload(stranger, "request.html.gz"), /row-level security/);
  await assert.rejects(() => upload(approved, "request.html.gz", "public"), /row-level security/);
});

test("an account that is not approved cannot upload at all", async () => {
  await asUser(stranger);
  await assert.rejects(() => upload(stranger, "request.html.gz"), /row-level security/);
});

test("uploads can never be read back, replaced, or removed from the browser", async () => {
  await asUser(approved);
  assert.equal((await db.query("select * from storage.objects")).rows.length, 0);
  assert.equal((await db.query("update storage.objects set name = 'x' where bucket_id = 'app-inbox'")).affectedRows, 0);
  assert.equal((await db.query("delete from storage.objects where bucket_id = 'app-inbox'")).affectedRows, 0);
  await db.exec("reset role");
  assert.equal((await db.query("select count(*)::int as n from storage.objects")).rows[0].n, 1, "the upload is still there");
});

test("the publish log is invisible to browser accounts", async () => {
  await asUser(approved);
  await assert.rejects(() => db.query("select * from public.tracker_publish_log"), /permission denied/);
  await assert.rejects(() => db.query("insert into public.tracker_publish_log(user_id, request_id, path) values ($1, gen_random_uuid(), 'x')", [approved]), /permission denied/);
});

test("the Edge Function's service role can do exactly what it needs and no more", async () => {
  await db.exec("reset role");
  await db.exec("set role service_role");
  assert.equal((await db.query("select user_id from public.tracker_allowed_users")).rows.length, 1);
  await db.query("insert into public.tracker_publish_log(user_id, request_id, path) values ($1, gen_random_uuid(), 'x')", [approved]);
  assert.equal((await db.query("select id from public.tracker_publish_log")).rows.length, 1);
  await assert.rejects(() => db.query("delete from public.tracker_publish_log"), /permission denied/);
  await assert.rejects(() => db.query("insert into public.tracker_allowed_users values ($1)", [stranger]), /permission denied/);
  await db.exec("reset role");
});
