import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { stampBuild } from "../integrate.js";
import { findBrowser, launchBrowser, startServer } from "./helpers/browser.js";
import { mockSupabase } from "./helpers/mock-supabase.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;
const app = readFileSync(new URL("../TennisTracker582-4.html", import.meta.url), "utf8");
const builds = [
  { build: 1, parent: null, publishedAt: "2026-12-01T00:00:00Z", note: "First" },
  { build: 2, parent: 1, publishedAt: "2026-12-02T00:00:00Z", note: "Bigger Ace button" },
  { build: 3, parent: 2, publishedAt: "2026-12-03T00:00:00Z" }
];
const file = (name, text) => ({ name, mimeType: "text/html", buffer: Buffer.from(text) });

test("the coach can publish, learn why a file failed, and restore an old version", { skip, timeout: 240000 }, async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 400, height: 880 } });
    const mock = await mockSupabase(context);
    await context.route(/\/builds\.json/, route => route.fulfill({ contentType: "application/json", body: JSON.stringify(builds) }));
    const page = await context.newPage();
    page.on("dialog", dialog => void dialog.accept());
    await page.goto(`${server.url}/TennisTracker582-4.html`, { waitUntil: "domcontentloaded" });
    await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });

    await page.getByRole("button", { name: "Open Cloud and backup" }).click();
    assert.equal(await page.locator("#cloud-updates").count(), 0, "updates are for signed-in coaches only");
    await page.getByLabel("Email").fill(mock.user.email);
    await page.getByLabel("Password").fill(mock.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const updates = page.locator("#cloud-updates");
    await updates.waitFor({ timeout: 15000 });
    const publish = updates.getByRole("button", { name: "Publish update" });
    assert.equal(await publish.isDisabled(), true);

    // A file ChatGPT broke is explained in plain words and cannot be published.
    await updates.locator('[data-upd="file"]').setInputFiles(file("broken.html", "<html><script>const x = 1;</script></html>"));
    await updates.locator('[data-upd="report"] strong').waitFor();
    assert.match(await updates.locator('[data-upd="report"]').innerText(), /cannot be published yet[\s\S]*Cloud hook/);
    assert.equal(await publish.isDisabled(), true);

    // A file made from an old build is refused with the way forward.
    await updates.locator('[data-upd="file"]').setInputFiles(file("old.html", stampBuild(app, 1)));
    await page.waitForFunction(() => /build 1, but the live app is build 3/.test(document.querySelector('#cloud-updates [data-upd="report"]').innerText));

    // A good file from the latest build is ready, and exactly its bytes reach the inbox.
    const good = `${stampBuild(app, 3)}\n<!-- Bigger Ace button -->`;
    await updates.locator('[data-upd="file"]').setInputFiles(file("good.html", good));
    await page.waitForFunction(() => /Ready to publish as build 4/.test(document.querySelector('#cloud-updates [data-upd="report"]').innerText));
    await updates.locator('[data-upd="note"]').fill("Bigger Ace button");
    await publish.click();
    await page.waitForFunction(() => /Published/.test(document.querySelector('#cloud-updates [data-upd="progress"]').innerText), null, { timeout: 60000 });
    const [request] = mock.publishRequests;
    assert.equal(request.note, "Bigger Ace button");
    assert.equal(request.allowUnstamped, false);
    assert.equal(request.path, `${mock.user.id}/${request.requestId}.html.gz`);
    assert.equal(gunzipSync(mock.uploads.get(request.path)).toString("utf8"), good);

    // When the pipeline rejects a file, the exact reason is shown with a message for ChatGPT.
    mock.progress = [{ state: "failed", message: "The app failed its automatic checks: layout." }];
    await updates.locator('[data-upd="file"]').setInputFiles(file("good2.html", `${good}\n<!-- again -->`));
    await page.waitForFunction(() => /Ready to publish/.test(document.querySelector('#cloud-updates [data-upd="report"]').innerText));
    await publish.click();
    await page.waitForFunction(() => /Not published: The app failed its automatic checks/.test(document.querySelector('#cloud-updates [data-upd="progress"]').innerText), null, { timeout: 30000 });
    await updates.locator('[data-upd="progress"]').getByRole("button", { name: "Copy a message for ChatGPT" }).waitFor();

    // Earlier versions can be restored; the live one is not offered.
    mock.progress = [{ state: "published" }];
    const rows = updates.locator('[data-upd="history"] div');
    assert.equal(await rows.count(), 2);
    assert.match(await rows.nth(0).innerText(), /Build 2/);
    await rows.nth(1).getByRole("button", { name: "Restore this version" }).click();
    await page.waitForFunction(() => /Published/.test(document.querySelector('#cloud-updates [data-upd="progress"]').innerText), null, { timeout: 30000 });
    const rollback = mock.publishRequests.at(-1);
    assert.equal(rollback.restoreBuild, 1);
    assert.equal(rollback.path, undefined, "a restore uploads nothing");
  } finally {
    await browser.close();
    server.stop();
  }
});
