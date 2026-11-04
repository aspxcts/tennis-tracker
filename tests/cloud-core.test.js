import test from "node:test";
import assert from "node:assert/strict";
import {
  canonical, validateBackup, summarize, toRecords, fromRecords, changesBetween,
  mergeRecords, applyChanges, recordKey, verifyRestored, preserveLocalDrafts, validateConfig
} from "../cloud-core.js";

const fixture = () => ({
  version: 143, lastSavedAt: "2026-01-01",
  players: [{ id: "p1", name: "Player one", notes: "Coaching notes" }, { id: "p2", name: "Player two" }],
  matches: [{
    id: "m1", status: "live", updatedAt: "2026-01-01", score: { points: [15, 0] },
    pointLog: [{ number: 1, winner: 0, note: "Wide serve" }],
    autosaveDraft: { serveNumber: 2, pointNote: "Draft" }
  }],
  programGroups: ["Morning group"], programLessons: [{ id: "lesson1", notes: "Footwork" }],
  tacticalVideos: [{ id: "video1", fileName: "clip.mp4", source: "record" }],
  printOutFiles: [{ id: "sheet1", name: "Worksheet.pdf" }],
  technicalVideoAnalyses: [{ id: "analysis1", transcript: "Turn earlier", audioId: "audio1" }],
  emptyCollection: [], settings: { academyName: "Test", tournaments: [] }
});

test("all collection data, string groups, ordering, and notes round trip", () => {
  const data = fixture();
  const restored = fromRecords(toRecords(data));
  verifyRestored(data, restored);
  assert.deepEqual(restored.players, data.players);
  assert.deepEqual(restored.matches[0].pointLog, data.matches[0].pointLog);
  assert.deepEqual(restored.programGroups, data.programGroups);
  assert.deepEqual(restored.emptyCollection, []);
  assert.equal(restored.matches[0].autosaveDraft, undefined);
  assert.equal(summarize(data).localFiles, 3);
});

test("canonical comparison is independent of object property ordering", () => {
  assert.equal(canonical({ x: 1, y: { b: 2, a: 3 } }), canonical({ y: { a: 3, b: 2 }, x: 1 }));
});

test("malformed, future, duplicate, dangerous, and embedded-media backups are rejected", () => {
  assert.throws(() => validateBackup({ players: [], matches: [] }), /version/);
  const future = fixture(); future.version = 999;
  assert.throws(() => validateBackup(future), /version/);
  const dup = fixture(); dup.players.push(dup.players[0]);
  assert.throws(() => validateBackup(dup), /Duplicate/);
  const missing = fixture(); delete missing.players[0].id;
  assert.throws(() => validateBackup(missing), /ID/);
  const media = fixture(); media.players[0].photo = "data:image/png;base64,private";
  assert.throws(() => validateBackup(media), /Embedded files/);
  const unsafe = JSON.parse('{"version":143,"players":[],"matches":[],"__proto__":{}}');
  assert.throws(() => validateBackup(unsafe), /Unsupported/);
});

test("cloud data with missing metadata is not silently discarded", () => {
  const records = toRecords(fixture());
  delete records[recordKey("__order", "programLessons")];
  assert.throws(() => fromRecords(records), /collection metadata/);
});

test("autosave timestamps and local-only drafts do not cause repeated network writes", () => {
  const data = fixture(), base = toRecords(data);
  data.lastSavedAt = "2026-02-01";
  data.matches[0].updatedAt = "2026-02-01";
  data.matches[0].autosaveDraft = { serveNumber: 1 };
  assert.deepEqual(changesBetween(base, toRecords(data)), []);
  data.matches[0].pointLog.push({ number: 2, winner: 1 });
  assert.equal(changesBetween(base, toRecords(data)).length, 1);
});

test("a lost acknowledgement and repeated import cannot duplicate records", () => {
  const local = toRecords(fixture());
  const remote = applyChanges({}, changesBetween({}, local));
  assert.deepEqual(changesBetween(remote, local), []);
  const retry = mergeRecords({}, local, remote);
  assert.equal(retry.conflicts.length, 0);
  assert.equal(fromRecords(retry.merged).matches.length, 1);
});

test("non-overlapping device changes merge without losing either edit", () => {
  const original = fixture(), base = toRecords(original);
  const local = structuredClone(original), remote = structuredClone(original);
  local.players[0].notes = "Local edit";
  remote.programLessons[0].notes = "Remote edit";
  const result = mergeRecords(base, toRecords(local), toRecords(remote));
  assert.equal(result.conflicts.length, 0);
  const merged = fromRecords(result.merged);
  assert.equal(merged.players[0].notes, "Local edit");
  assert.equal(merged.programLessons[0].notes, "Remote edit");
});

test("same-record edits and delete-vs-edit conflicts require an explicit choice", () => {
  const original = fixture(), base = toRecords(original);
  const local = structuredClone(original), remote = structuredClone(original);
  local.players[0].notes = "Local edit";
  remote.players[0].notes = "Remote edit";
  assert.equal(mergeRecords(base, toRecords(local), toRecords(remote)).conflicts.length, 1);
  const useCloud = fromRecords(mergeRecords(base, toRecords(local), toRecords(remote), "cloud").merged);
  assert.equal(useCloud.players[0].notes, "Remote edit");
  const deleted = toRecords(original);
  delete deleted[recordKey("players", "p1")];
  assert.equal(mergeRecords(base, deleted, toRecords(remote)).conflicts.length, 1);
});

test("tombstones delete records and survive incremental synchronization", () => {
  const data = fixture(), base = toRecords(data);
  data.players.pop();
  const changes = changesBetween(base, toRecords(data));
  assert.ok(changes.some(record => record.collection === "players" && record.data === null));
  assert.equal(fromRecords(applyChanges(base, changes)).players.length, 1);
});

test("device-only live draft is preserved only when the match has not changed remotely", () => {
  const local = fixture(), restored = fromRecords(toRecords(local));
  preserveLocalDrafts(restored, local);
  assert.deepEqual(restored.matches[0].autosaveDraft, local.matches[0].autosaveDraft);
  const changed = fromRecords(toRecords(local));
  changed.matches[0].status = "completed";
  preserveLocalDrafts(changed, local);
  assert.equal(changed.matches[0].autosaveDraft, undefined);
});

test("restore verification detects altered points and missing notes", () => {
  const data = fixture(), restored = fromRecords(toRecords(data));
  restored.matches[0].pointLog[0].winner = 1;
  assert.throws(() => verifyRestored(data, restored), /verification failed/);
});

test("configuration accepts public keys and refuses privileged credentials", () => {
  assert.equal(validateConfig({ supabaseUrl: "", supabaseKey: "" }), false);
  assert.equal(validateConfig({ supabaseUrl: "https://example.supabase.co", supabaseKey: "sb_publishable_test" }), true);
  const jwt = role => `header.${btoa(JSON.stringify({ role }))}.signature`;
  assert.equal(validateConfig({ supabaseUrl: "https://example.supabase.co", supabaseKey: jwt("anon") }), true);
  assert.throws(() => validateConfig({ supabaseUrl: "https://example.supabase.co", supabaseKey: jwt("service_role") }), /never a secret/);
  assert.throws(() => validateConfig({ supabaseUrl: "https://example.supabase.co", supabaseKey: "sb_secret_test" }), /never a secret/);
  assert.throws(() => validateConfig({ supabaseUrl: "http://example.supabase.co", supabaseKey: "sb_publishable_test" }), /HTTPS/);
});
