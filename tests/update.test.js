import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stampBuild } from "../integrate.js";
import { APP_FILE, SHELL_ASSETS, setServiceWorkerVersion } from "../scripts/prepare-build.js";
import { findBrowser, launchBrowser, startServer } from "./helpers/browser.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;
const repo = new URL("..", import.meta.url);

function publishLocally(dir, build) {
  const html = readFileSync(new URL(APP_FILE, repo), "utf8");
  writeFileSync(join(dir, APP_FILE), stampBuild(html, build));
  writeFileSync(join(dir, "sw.js"), setServiceWorkerVersion(readFileSync(new URL("sw.js", repo), "utf8"), `b${build}-test`));
}

test("a published build reaches an installed app: notice, one-tap install, safety copy", { skip, timeout: 300000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tt-update-"));
  mkdirSync(join(dir, "icons"));
  for (const path of SHELL_ASSETS) cpSync(new URL(path, repo), join(dir, path));
  publishLocally(dir, 1);
  const server = await startServer({ root: dir });
  const browser = await launchBrowser();
  try {
    const page = await (await browser.newContext({ viewport: { width: 400, height: 880 } })).newPage();
    const open = async () => {
      await page.goto(`${server.url}/TennisTracker582-4.html`, { waitUntil: "domcontentloaded" });
      await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });
    };
    await open();
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="tt-build"]').content), "1");

    // The coach publishes build 2 while the app is installed on the phone.
    publishLocally(dir, 2);
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    const notice = page.locator("#cloud-notice");
    await page.locator("#cloud-notice", { hasText: /New app version ready/ }).waitFor({ state: "visible", timeout: 60000 });
    assert.match(await notice.innerText(), /New app version ready/);
    assert.equal(await page.evaluate(() => document.querySelector('meta[name="tt-build"]').content), "1", "nothing changes until the coach taps");

    await page.locator("#cloud-badge").click();
    await page.waitForFunction(() => document.querySelector('meta[name="tt-build"]')?.content === "2", null, { timeout: 60000 });
    await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });
    await page.waitForFunction(() => !/New app version/.test(document.querySelector("#cloud-notice")?.innerText ?? ""));

    const caches = await page.evaluate(() => globalThis.caches.keys());
    assert.equal(caches.filter(name => name.includes(":b2-test")).length, 1);
    assert.equal(caches.filter(name => name.includes(":b1-test")).length, 0, "the old shell is removed");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator("#cloud-entry button").click();
    await page.locator("#cloud-snapshots button").first().waitFor({ timeout: 10000 });
    assert.match(await page.locator("#cloud-snapshots").innerText(), /Download copy from/);
    assert.match(await page.locator("#cloud-panel").innerText(), /App build 2/);
  } finally {
    await browser.close();
    server.stop();
  }
});
