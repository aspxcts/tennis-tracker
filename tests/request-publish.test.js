import test from "node:test";
import assert from "node:assert/strict";

const SUPA = "https://project.supabase.co";
const user = "11111111-2222-4333-8444-555555555555";
const other = "99999999-2222-4333-8444-555555555555";
const requestId = "0b0c1d2e-3f40-4152-8364-758697a8b9ca";
const secrets = { SUPABASE_URL: SUPA, SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_admin_value" }), GITHUB_PUBLISH_TOKEN: "github-pat-secret" };

let serve;
globalThis.Deno = { env: { get: key => secrets[key] }, serve: handler => { serve = handler; } };
await import("../supabase/functions/request-publish/index.ts");

function world(overrides = {}) {
  const state = {
    approved: true, recent: 0, objects: new Set([`${user}/${requestId}.html.gz`]), logged: new Set(), githubStatus: 204,
    runs: [], jobs: [], annotations: [], dispatched: [], oldFiles: [], removed: [], userLookups: [], adminCalls: [], ...overrides
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
    const auth = new Headers(init.headers).get("authorization");
    const apikey = new Headers(init.headers).get("apikey");
    if (url.host === "project.supabase.co" && url.pathname === "/auth/v1/user") state.userLookups.push({ apikey, auth });
    else if (url.host === "project.supabase.co") state.adminCalls.push({ apikey, auth });
    if (url.host === "api.github.com") {
      assert.equal(auth, "Bearer github-pat-secret");
      if (url.pathname.endsWith("/dispatches")) {
        state.dispatched.push(JSON.parse(init.body));
        return new Response(null, { status: state.githubStatus });
      }
      if (url.pathname.endsWith("/actions/runs")) return json({ workflow_runs: state.runs });
      if (url.pathname.endsWith("/jobs")) return json({ jobs: state.jobs });
      if (url.pathname.endsWith("/annotations")) return json(state.annotations);
    }
    if (url.pathname === "/auth/v1/user") return auth === "Bearer coach-jwt" ? json({ id: user }) : json({}, 401);
    if (url.pathname === "/rest/v1/tracker_allowed_users") return json(state.approved && url.search.includes(`eq.${user}`) ? [{ user_id: user }] : []);
    if (url.pathname === "/rest/v1/tracker_publish_log") {
      if (init.method === "POST") {
        const { request_id } = JSON.parse(init.body);
        if (state.logged.has(request_id)) return json({}, 409);
        state.logged.add(request_id);
        return json({}, 201);
      }
      if (url.search.includes("request_id=eq.")) return json(state.logged.has(url.searchParams.get("request_id").slice(3)) && url.search.includes(`eq.${user}`) ? [{ requested_at: new Date().toISOString() }] : []);
      return json([], 200, { "content-range": `*/${state.recent}` });
    }
    if (url.pathname.startsWith("/storage/v1/object/sign/app-inbox/")) {
      const path = decodeURIComponent(url.pathname.replace("/storage/v1/object/sign/app-inbox/", ""));
      return state.objects.has(path) ? json({ signedURL: `/object/sign/app-inbox/${path}?token=t0k.en` }) : json({}, 400);
    }
    if (url.pathname === "/storage/v1/object/list/app-inbox") return json(state.oldFiles);
    if (url.pathname === "/storage/v1/object/app-inbox" && init.method === "DELETE") {
      state.removed.push(...JSON.parse(init.body).prefixes);
      return json({});
    }
    throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
  };
  return state;
}

const call = (path, body, { token = "coach-jwt", origin = "https://aspxcts.github.io", method = "POST" } = {}) =>
  serve(new Request(`${SUPA}/functions/v1/request-publish${path}`, {
    method, headers: { authorization: token ? `Bearer ${token}` : "", apikey: "sb_publishable_from_browser", origin, "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined
  }));
const publish = (extra = {}) => ({ requestId, path: `${user}/${requestId}.html.gz`, ...extra });

test("only the app's own origin is allowed by CORS", async () => {
  world();
  const allowed = await call("", {}, { method: "OPTIONS" });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://aspxcts.github.io");
  const stranger = await call("", {}, { method: "OPTIONS", origin: "https://evil.example" });
  assert.equal(stranger.headers.get("access-control-allow-origin"), null);
});

test("requests without a valid sign-in, or from an unapproved account, are refused before any work", async () => {
  const state = world();
  assert.equal((await call("", publish(), { token: "" })).status, 401);
  assert.equal((await call("", publish(), { token: "forged" })).status, 401);
  state.approved = false;
  assert.equal((await call("", publish())).status, 403);
  assert.equal(state.dispatched.length, 0);
  assert.equal(state.logged.size, 0);
});

test("a valid request starts the workflow with the signed link and tidy inputs", async () => {
  const state = world({ oldFiles: [{ name: "stale.html.gz", created_at: "2020-01-01T00:00:00Z" }, { name: "fresh.html.gz", created_at: new Date().toISOString() }] });
  const response = await call("", publish({ allowUnstamped: true, note: `Bigger buttons\nand more${"!".repeat(300)}` }));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true, requestId });
  const [dispatch] = state.dispatched;
  assert.equal(dispatch.ref, "main");
  assert.equal(dispatch.inputs.request_id, requestId);
  assert.equal(dispatch.inputs.source_url, `${SUPA}/storage/v1/object/sign/app-inbox/${user}/${requestId}.html.gz?token=t0k.en`);
  assert.equal(dispatch.inputs.allow_unstamped, "true");
  assert.equal(dispatch.inputs.restore_build, "");
  assert.ok(dispatch.inputs.note.length <= 200 && !dispatch.inputs.note.includes("\n"));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(state.removed, [`${user}/stale.html.gz`], "only expired uploads are cleaned up");
});

test("a request can only name the caller's own upload, with a valid id", async () => {
  const state = world({ objects: new Set([`${other}/${requestId}.html.gz`]) });
  for (const bad of [
    { requestId, path: `${other}/${requestId}.html.gz` },
    { requestId, path: `${user}/../${other}/${requestId}.html.gz` },
    { requestId, path: `${user}/other-name.html.gz` },
    { requestId: "not-a-uuid", path: `${user}/not-a-uuid.html.gz` },
    {}
  ]) assert.equal((await call("", bad)).status, 400);
  assert.equal(state.dispatched.length, 0);
});

test("a missing upload, a replayed request, and too many requests are each refused", async () => {
  let state = world({ objects: new Set() });
  assert.equal((await call("", publish())).status, 400);
  assert.equal(state.dispatched.length, 0);
  state = world();
  assert.equal((await call("", publish())).status, 202);
  assert.equal((await call("", publish())).status, 409);
  assert.equal(state.dispatched.length, 1);
  state = world({ recent: 10 });
  assert.equal((await call("", publish())).status, 429);
  assert.equal(state.dispatched.length, 0);
});

test("a GitHub failure is reported without leaking any secret", async () => {
  world({ githubStatus: 403 });
  const response = await call("", publish());
  assert.equal(response.status, 502);
  const text = await response.text();
  for (const secret of ["sb_secret_admin_value", "github-pat-secret"]) assert.ok(!text.includes(secret));
});

test("the new-style secret key travels only in apikey; the browser's key identifies the user lookup", async () => {
  const state = world();
  assert.equal((await call("", publish())).status, 202);
  assert.deepEqual(state.userLookups, [{ apikey: "sb_publishable_from_browser", auth: "Bearer coach-jwt" }]);
  assert.ok(state.adminCalls.length > 3);
  for (const callMade of state.adminCalls) assert.deepEqual(callMade, { apikey: "sb_secret_admin_value", auth: null });
});

test("a project that only has the legacy service_role JWT still works", async () => {
  const keep = { ...secrets };
  delete secrets.SUPABASE_SECRET_KEYS;
  secrets.SUPABASE_SERVICE_ROLE_KEY = "eyJlegacy.service.role";
  try {
    const state = world();
    assert.equal((await call("", publish())).status, 202);
    for (const callMade of state.adminCalls) assert.deepEqual(callMade, { apikey: "eyJlegacy.service.role", auth: "Bearer eyJlegacy.service.role" });
  } finally {
    for (const key of Object.keys(secrets)) delete secrets[key];
    Object.assign(secrets, keep);
  }
});

test("a rollback names a build number instead of an upload", async () => {
  const state = world({ objects: new Set() });
  assert.equal((await call("", { requestId, restoreBuild: 3 })).status, 202);
  assert.equal(state.dispatched[0].inputs.restore_build, "3");
  assert.equal(state.dispatched[0].inputs.source_url, "");
  for (const bad of [0, -1, 1.5, "3", 1000000]) {
    const id = "1b0c1d2e-3f40-4152-8364-758697a8b9ca";
    assert.equal((await call("", { requestId: id, restoreBuild: bad })).status, 400);
  }
});

test("progress reports queued, running, published and the exact reason for a failure", async () => {
  const state = world();
  await call("", publish());
  assert.deepEqual(await (await call("/status", { requestId })).json(), { state: "queued" });
  state.runs = [{ id: 7, display_title: `Publish ${requestId}`, status: "in_progress" }];
  assert.deepEqual(await (await call("/status", { requestId })).json(), { state: "running" });
  state.runs = [{ id: 7, display_title: `Publish ${requestId}`, status: "completed", conclusion: "success" }];
  assert.deepEqual(await (await call("/status", { requestId })).json(), { state: "published" });
  state.runs = [{ id: 7, display_title: `Publish ${requestId}`, status: "completed", conclusion: "failure" }];
  state.jobs = [{ id: 70, conclusion: "failure" }];
  state.annotations = [{ annotation_level: "failure", title: "Not published", message: "This file was made from app build 1, but the live app is build 3." }];
  assert.deepEqual(await (await call("/status", { requestId })).json(), { state: "failed", message: "This file was made from app build 1, but the live app is build 3." });
  state.annotations = [];
  assert.match((await (await call("/status", { requestId })).json()).message, /Tell the app owner/);
});

test("progress is only shown to the account that made the request", async () => {
  world();
  assert.equal((await call("/status", { requestId })).status, 404);
});
