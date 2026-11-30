const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "content-type": "application/json"
};

// In-memory stand-in for the Supabase Auth + tracker RPC contract in supabase/schema.sql.
// mode: "ok" | "offline" (connection fails) | "expired" (HTTP 401) | "broken" (HTTP 500)
export async function mockSupabase(context) {
  const mock = {
    mode: "ok",
    revision: 0,
    records: new Map(),
    password: "correct-password",
    user: { id: "11111111-2222-4333-8444-555555555555", email: "coach@example.test" },
    requests: []
  };
  await context.route(/\.supabase\.co\//, async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(request.url());
    let body = {};
    try { body = request.postDataJSON() ?? {}; } catch { /* no JSON body */ }
    mock.requests.push(url.pathname);
    const json = (status, value) => route.fulfill({ status, headers: cors, body: JSON.stringify(value) });
    if (mock.mode === "offline") return route.abort("internetdisconnected");
    if (mock.mode === "expired") return json(401, { message: "JWT expired" });
    if (mock.mode === "broken") return json(500, { message: "database unavailable" });
    if (url.pathname === "/auth/v1/token") {
      if (body.password !== undefined && body.password !== mock.password) {
        return json(400, { error: "invalid_grant", msg: "Invalid login credentials" });
      }
      return json(200, {
        access_token: "mock-access", refresh_token: "mock-refresh", token_type: "bearer",
        expires_at: Math.floor(Date.now() / 1000) + 3600, user: mock.user
      });
    }
    if (url.pathname.endsWith("/rpc/tracker_pull")) {
      const records = [...mock.records.values()].filter(record => record.revision > body.p_since);
      return json(200, { revision: mock.revision, records });
    }
    if (url.pathname.endsWith("/rpc/tracker_push")) {
      if (body.p_revision !== mock.revision) return json(200, { conflict: true, revision: mock.revision });
      mock.revision += 1;
      for (const change of body.p_changes) {
        mock.records.set(JSON.stringify([change.collection, change.id]), { ...change, revision: mock.revision });
      }
      return json(200, { revision: mock.revision });
    }
    return json(404, { message: "Unexpected request" });
  });
  return mock;
}
