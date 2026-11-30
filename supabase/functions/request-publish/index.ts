// Supabase Edge Function: lets an approved coach publish an app update from inside the app.
//   POST /request-publish          start a publish (an uploaded file, or restoreBuild: N)
//   POST /request-publish/status   progress of a request the same user started
// It never builds or runs anything itself: it only checks who is asking, validates the request,
// and starts the "Publish app update" GitHub workflow, where every safety check happens.
// Secrets (set in Supabase, never in the app): GITHUB_PUBLISH_TOKEN, plus the built-in
// SUPABASE_URL and SUPABASE_SECRET_KEYS (or the legacy SUPABASE_SERVICE_ROLE_KEY). Optional: GITHUB_REPO, ALLOWED_ORIGIN.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HOURLY_LIMIT = 10;
const env = key => Deno.env.get(key);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cors(request) {
  const allowed = env("ALLOWED_ORIGIN") || "https://aspxcts.github.io";
  const headers = { "Content-Type": "application/json", Vary: "Origin" };
  if (request.headers.get("origin") === allowed) {
    headers["Access-Control-Allow-Origin"] = allowed;
    headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type, x-client-info";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
  }
  return headers;
}

const supabase = (path, init = {}) => fetch(`${env("SUPABASE_URL")}${path}`, {
  ...init,
  headers: { ...adminHeaders(), "Content-Type": "application/json", ...init.headers }
});

// Current projects inject SUPABASE_SECRET_KEYS (sb_secret_... values, which are not JWTs and
// travel only in the apikey header); older ones only have the legacy service_role JWT.
function adminHeaders() {
  let key = env("SUPABASE_SERVICE_ROLE_KEY");
  try {
    const keys = JSON.parse(env("SUPABASE_SECRET_KEYS") || "null");
    if (keys) key = keys.default ?? Object.values(keys)[0] ?? key;
  } catch { /* fall back to the legacy key */ }
  return key?.startsWith("eyJ") ? { apikey: key, Authorization: `Bearer ${key}` } : { apikey: key };
}

const github = path => fetch(`https://api.github.com/repos/${env("GITHUB_REPO") || "aspxcts/tennis-tracker"}${path}`, {
  headers: {
    Authorization: `Bearer ${env("GITHUB_PUBLISH_TOKEN")}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "tennis-tracker-publisher"
  }
});

async function approvedUser(request) {
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "")?.[1];
  if (!token) throw new HttpError(401, "Sign in again.");
  // The same publishable key the browser used to sign in identifies the project to Auth.
  const publishable = request.headers.get("apikey") || Object.values(JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS") || "{}"))[0];
  const who = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: publishable, Authorization: `Bearer ${token}` } });
  const user = who.ok ? await who.json() : null;
  if (!user?.id || !UUID.test(user.id)) throw new HttpError(401, "Sign in again.");
  const rows = await (await supabase(`/rest/v1/tracker_allowed_users?select=user_id&user_id=eq.${user.id}`)).json();
  if (!Array.isArray(rows) || rows.length !== 1) throw new HttpError(403, "This account is not approved to publish app updates.");
  return user.id;
}

async function startPublish(userId, body) {
  const { requestId, path, restoreBuild } = body;
  if (!UUID.test(requestId ?? "")) throw new HttpError(400, "Invalid request.");
  const rollback = restoreBuild !== undefined && restoreBuild !== null;
  if (rollback ? !Number.isInteger(restoreBuild) || restoreBuild < 1 || restoreBuild > 999999 : path !== `${userId}/${requestId}.html.gz`) {
    throw new HttpError(400, "Invalid request.");
  }

  const since = new Date(Date.now() - 3600000).toISOString();
  const recent = await supabase(`/rest/v1/tracker_publish_log?select=id&user_id=eq.${userId}&requested_at=gte.${since}`, { headers: { Prefer: "count=exact", Range: "0-0" } });
  if (Number(/\/(\d+)$/.exec(recent.headers.get("content-range") || "")?.[1] ?? 0) >= HOURLY_LIMIT) {
    throw new HttpError(429, "Too many publish requests this hour. Try again later.");
  }
  const logged = await supabase("/rest/v1/tracker_publish_log", { method: "POST", body: JSON.stringify({ user_id: userId, request_id: requestId, path: rollback ? `rollback:${restoreBuild}` : path }) });
  if (logged.status === 409) throw new HttpError(409, "This request was already sent.");
  if (!logged.ok) throw new HttpError(500, "Could not record the request.");

  let sourceUrl = "";
  if (!rollback) {
    const signed = await supabase(`/storage/v1/object/sign/app-inbox/${path}`, { method: "POST", body: JSON.stringify({ expiresIn: 900 }) });
    const link = signed.ok ? (await signed.json()).signedURL : null;
    if (!link) throw new HttpError(400, "The uploaded file was not found. Choose the file and publish again.");
    sourceUrl = `${env("SUPABASE_URL")}/storage/v1${link}`;
  }

  const dispatch = await fetch(`https://api.github.com/repos/${env("GITHUB_REPO") || "aspxcts/tennis-tracker"}/actions/workflows/publish.yml/dispatches`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env("GITHUB_PUBLISH_TOKEN")}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "tennis-tracker-publisher" },
    body: JSON.stringify({
      ref: "main",
      inputs: {
        request_id: requestId, source_url: sourceUrl, restore_build: rollback ? String(restoreBuild) : "",
        allow_unstamped: String(body.allowUnstamped === true), note: String(body.note ?? "").replace(/[\r\n]+/g, " ").slice(0, 200)
      }
    })
  });
  if (dispatch.status !== 204) {
    console.error("GitHub refused the dispatch", dispatch.status);
    throw new HttpError(502, "The publishing service could not be started. Tell the app owner.");
  }
  void cleanInbox(userId).catch(() => {});
  return { ok: true, requestId };
}

// Uploads are only needed for minutes; keep the free storage quota clear.
async function cleanInbox(userId) {
  const listed = await supabase("/storage/v1/object/list/app-inbox", { method: "POST", body: JSON.stringify({ prefix: userId, limit: 100 }) });
  const old = (await listed.json()).filter(item => Date.now() - Date.parse(item.created_at) > 86400000).map(item => `${userId}/${item.name}`);
  if (old.length) await supabase("/storage/v1/object/app-inbox", { method: "DELETE", body: JSON.stringify({ prefixes: old }) });
}

async function progress(userId, body) {
  const { requestId } = body;
  if (!UUID.test(requestId ?? "")) throw new HttpError(400, "Invalid request.");
  const rows = await (await supabase(`/rest/v1/tracker_publish_log?select=requested_at&user_id=eq.${userId}&request_id=eq.${requestId}`)).json();
  if (!rows?.length) throw new HttpError(404, "Unknown request.");
  const runs = (await (await github("/actions/runs?event=workflow_dispatch&per_page=20")).json()).workflow_runs ?? [];
  const run = runs.find(item => item.display_title === `Publish ${requestId}`);
  if (!run) return { state: "queued" };
  if (run.status !== "completed") return { state: "running" };
  if (run.conclusion === "success") return { state: "published" };
  const jobs = (await (await github(`/actions/runs/${run.id}/jobs`)).json()).jobs ?? [];
  const failed = jobs.find(job => job.conclusion === "failure");
  const notes = failed ? await (await github(`/check-runs/${failed.id}/annotations`)).json() : [];
  const note = Array.isArray(notes) ? notes.find(item => item.annotation_level === "failure" && item.title === "Not published") : null;
  return {
    state: "failed",
    message: note?.message?.slice(0, 2000) || "The update could not be published. Tell the app owner."
  };
}

export async function handle(request) {
  const headers = cors(request);
  const reply = (status, value) => new Response(JSON.stringify(value), { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  try {
    if (request.method !== "POST") throw new HttpError(405, "Use POST.");
    const userId = await approvedUser(request);
    const body = await request.json().catch(() => ({}));
    const status = new URL(request.url).pathname.endsWith("/status");
    const result = status ? await progress(userId, body) : await startPublish(userId, body);
    return reply(status ? 200 : 202, result);
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message });
    console.error("request-publish failed", error);
    return reply(500, { error: "Something went wrong. Tell the app owner." });
  }
}

Deno.serve(handle);
