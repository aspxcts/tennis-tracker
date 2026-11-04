import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const ownerA = "00000000-0000-0000-0000-000000000001";
const ownerB = "00000000-0000-0000-0000-000000000002";
const denied = "00000000-0000-0000-0000-000000000003";
let db;
test.before(async () => {
  db = new PGlite();
  await db.exec(`
    create schema auth;
    create table auth.users(id uuid primary key);
    create role anon;
    create role authenticated;
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$;
    insert into auth.users values ('${ownerA}'), ('${ownerB}'), ('${denied}');
  `);
  await db.exec(await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  await db.exec(`insert into public.tracker_allowed_users values ('${ownerA}'), ('${ownerB}')`);
});
test.after(async () => { await db?.close(); });

async function asUser(id) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec("set role authenticated");
}
async function pull(since = 0) {
  return (await db.query("select public.tracker_pull($1) as result", [since])).rows[0].result;
}
async function push(revision, changes) {
  return (await db.query("select public.tracker_push($1, $2::jsonb) as result", [revision, JSON.stringify(changes)])).rows[0].result;
}

test("installed SQL enforces atomic revisions, private owners, approvals, and tombstones", async () => {
  await asUser(ownerA);
  assert.deepEqual(await pull(), { revision: 0, records: [] });
  const record = { collection: "players", id: "p1", data: { id: "p1", notes: "A private note" } };
  assert.deepEqual(await push(0, [record]), { revision: 1 });
  assert.deepEqual(await push(0, [record]), { conflict: true, revision: 1 });
  assert.deepEqual(await pull(1), { revision: 1, records: [] });
  assert.equal((await pull()).records[0].data.notes, "A private note");
  await assert.rejects(() => db.query("select * from public.tracker_records"), /permission denied/);
  await assert.rejects(() => db.query("insert into public.tracker_allowed_users values ($1)", [denied]), /permission denied/);
  await assert.rejects(() => db.query("update public.tracker_records set data = '{}'"), /permission denied/);

  await asUser(ownerB);
  assert.deepEqual(await pull(), { revision: 0, records: [] });
  await push(0, [{ ...record, data: { id: "p1", notes: "B private note" } }]);
  assert.equal((await pull()).records[0].data.notes, "B private note");

  await asUser(ownerA);
  await assert.rejects(() => push(1, [
    { ...record, data: { id: "p1", notes: "Must roll back" } },
    { collection: "", id: "bad", data: {} }
  ]), /Invalid record/);
  assert.equal((await pull()).revision, 1);
  assert.equal((await pull()).records[0].data.notes, "A private note");
  await assert.rejects(() => push(1, [record, record]), /Duplicate/);
  await assert.rejects(() => push(1, [{ collection: "players", id: "x" }]), /Invalid record/);
  await push(1, [{ ...record, data: null }]);
  assert.deepEqual((await pull(1)).records[0], { collection: "players", id: "p1", data: null });
  assert.match((await pull(999)).error, /Invalid sync cursor/);
  assert.match((await pull(null)).error, /Invalid sync cursor/);

  await asUser(denied);
  assert.match((await pull()).error, /not approved/);
  await assert.rejects(() => push(0, [record]), /not approved/);
  await db.exec("reset role; set role anon");
  await assert.rejects(() => pull(), /permission denied/);
  await assert.rejects(() => push(0, [record]), /permission denied/);
});
