import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("the app's inline scoring code parses after cloud integration", async () => {
  const html = await readFile(new URL("../TennisTracker582-4.html", import.meta.url), "utf8");
  let count = 0;
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    new vm.Script(script);
    count++;
  }
  assert.ok(count > 0);
});

for (const scope of ["https://example.test/", "https://example.test/tennis-tracker-beta/"]) {
  test(`offline shell is scoped and excludes API/private data: ${scope}`, async () => {
    const listeners = {};
    const deleted = [];
    let cachedRequests;
    let activeCache;
    const prefix = `tennis-tracker-shell-${encodeURIComponent(scope)}:`;
    const otherScopeCache = "tennis-tracker-shell-another-scope:v1";
    const cache = {
      addAll: async requests => { cachedRequests = requests; },
      match: async url => new Response(`cached:${url}`)
    };
    const context = {
      self: {
        registration: { scope },
        addEventListener: (name, callback) => { listeners[name] = callback; },
        clients: { claim: async () => {} }, skipWaiting: async () => {}
      },
      caches: {
        open: async name => { activeCache = name; return cache; },
        keys: async () => [`${prefix}old`, activeCache, otherScopeCache],
        delete: async name => { deleted.push(name); }
      },
      URL, Request, Response, fetch: async () => { throw new Error("Unexpected network fallback"); }
    };
    vm.runInNewContext(await readFile(new URL("../sw.js", import.meta.url), "utf8"), context);
    let install;
    listeners.install({ waitUntil: promise => { install = promise; } });
    await install;
    assert.ok(cachedRequests.length >= 10);
    for (const request of cachedRequests) {
      assert.ok(request.url.startsWith(scope));
      assert.ok(!request.url.includes("backup"));
      const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
      const file = path || "index.html";
      await readFile(new URL(`../${file}`, import.meta.url));
    }
    let activation;
    listeners.activate({ waitUntil: promise => { activation = promise; } });
    await activation;
    assert.deepEqual(deleted, [`${prefix}old`]);
    let response;
    listeners.fetch({
      request: new Request(new URL("cloud.js", scope)),
      respondWith: promise => { response = promise; }
    });
    assert.match(await (await response).text(), /^cached:/);
    for (const url of [
      "https://example.supabase.co/rest/v1/rpc/tracker_pull",
      new URL("private-backup.json", scope).href,
      new URL("../another-app/index.html", scope).href
    ]) {
      // At the root scope ../index.html is itself a public shell asset.
      if (url === new URL("index.html", scope).href) continue;
      listeners.fetch({
        request: new Request(url),
        respondWith: () => { assert.fail(`Must not cache ${url}`); }
      });
    }
    listeners.fetch({
      request: new Request(new URL("cloud.js", scope), { method: "POST" }),
      respondWith: () => { assert.fail("Must not cache POST requests"); }
    });
  });
}
