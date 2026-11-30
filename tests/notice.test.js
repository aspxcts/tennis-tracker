import test from "node:test";
import assert from "node:assert/strict";
import { findBrowser, launchBrowser, startServer } from "./helpers/browser.js";
import { mockSupabase } from "./helpers/mock-supabase.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;

test("the cloud notice stays hidden unless something needs attention", { skip, timeout: 240000 }, async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 400, height: 880 } });
    const mock = await mockSupabase(context);
    const page = await context.newPage();
    const notice = page.locator("#cloud-notice");
    const entry = page.locator("#cloud-entry");
    const settle = () => page.waitForTimeout(250);
    const openSettings = async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await entry.waitFor({ timeout: 10000 });
    };
    const syncNow = async () => {
      await page.locator("#cloud-badge, #cloud-entry button").first().waitFor({ state: "attached" });
      await entry.getByRole("button", { name: "Cloud & backup" }).click();
      await page.getByRole("button", { name: "Sync now" }).click();
      await settle();
      await page.getByRole("button", { name: "Close cloud settings" }).click();
    };

    await page.goto(`${server.url}/TennisTracker582-4.html`, { waitUntil: "domcontentloaded" });
    await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });

    // Not yet backed up: a reminder that can be dismissed, and returns on the next launch.
    await notice.waitFor({ state: "visible", timeout: 10000 });
    assert.match(await notice.innerText(), /Not backed up to the cloud yet/);
    await page.getByRole("button", { name: "Hide this notice" }).click();
    await notice.waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await notice.waitFor({ state: "visible", timeout: 30000 });

    // Sign in, upload, and the notice goes away for good.
    await page.getByRole("button", { name: "Open Cloud and backup" }).click();
    await page.getByLabel("Email").fill(mock.user.email);
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Invalid login credentials").first().waitFor();
    await page.getByLabel("Password").fill(mock.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Upload this device and verify cloud copy" }).click();
    await page.locator("#cloud-status", { hasText: /^Cloud verified/ }).waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "Close cloud settings" }).click();
    await notice.waitFor({ state: "hidden" });
    assert.ok(mock.records.size > 0, "the workspace reached the mock backend");

    // Status and the way into the Cloud panel live in Settings > Data, once.
    await openSettings();
    assert.equal(await page.locator("#cloud-entry").count(), 1);
    assert.match(await page.locator("#cloud-entry-status").innerText(), /^Cloud verified/);
    assert.ok(await entry.evaluate(node => node.nextElementSibling?.matches('[data-action="export-all"]')),
      "the row sits directly above Export complete backup");

    // A weak connection is routine and must never interrupt scoring.
    mock.mode = "offline";
    await syncNow();
    await settle();
    assert.match(await page.locator("#cloud-entry-status").innerText(), /Cloud unreachable/);
    await notice.waitFor({ state: "hidden" });

    // A genuine problem is surfaced, can be dismissed, and a different problem raises it again.
    mock.mode = "expired";
    await syncNow();
    await notice.waitFor({ state: "visible" });
    assert.match(await notice.innerText(), /Sign-in expired or invalid/);
    await page.getByRole("button", { name: "Hide this notice" }).click();
    await notice.waitFor({ state: "hidden" });
    await syncNow();
    await settle();
    assert.equal(await notice.isHidden(), true, "the same problem stays dismissed");
    mock.mode = "broken";
    await syncNow();
    await notice.waitFor({ state: "visible" });
    assert.match(await notice.innerText(), /database unavailable/);

    // Recovery clears the notice by itself.
    mock.mode = "ok";
    await syncNow();
    await notice.waitFor({ state: "hidden" });

    // A failed device save is always shown: it is the one failure that risks the coach's data.
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = function put() { throw new DOMException("disk full", "QuotaExceededError"); };
    });
    await page.locator('[data-setting="defaultBestOf"]').selectOption("5");
    await notice.waitFor({ state: "visible", timeout: 10000 });
    assert.match(await notice.innerText(), /Device save failed/);
  } finally {
    await browser.close();
    server.stop();
  }
});
