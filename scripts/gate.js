// Usage: node scripts/gate.js [dir]
// Final check before a build is published: serves `dir` hermetically in headless Chrome and
// verifies the things ChatGPT edits are most likely to break. Exits 1 and lists every failure.
import { resolve } from "node:path";
import { launchBrowser, startServer, startLiveMatch } from "../tests/helpers/browser.js";
import { layoutFailures, measureColumns } from "../tests/helpers/layout.js";

const dir = resolve(process.argv[2] ?? ".");
const failures = [];
const passed = [];
const check = async (name, run) => {
  try {
    const problems = await run();
    if (problems?.length) failures.push(...problems.map(problem => `${name}: ${problem}`));
    else passed.push(name);
  } catch (error) {
    failures.push(`${name}: ${error.message.split("\n")[0]}`);
  }
};

const server = await startServer({ root: dir });
const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 400, height: 880 } });
  // Hermetic: nothing outside the app's own files may be needed to start.
  await context.route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => route.abort());
  const page = await context.newPage();
  const scriptErrors = [];
  page.on("pageerror", error => scriptErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && !/Failed to load resource|net::ERR/.test(message.text())) scriptErrors.push(message.text());
  });

  await check("The app opens", async () => {
    await page.goto(`${server.url}/TennisTracker582-4.html`, { waitUntil: "domcontentloaded" });
    await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });
    const cloud = await page.evaluate(() => Boolean(window.tennisCloud));
    const broken = await page.locator('#cloud-notice[data-tone="error"]').isVisible();
    return [...(cloud ? [] : ["the cloud connection did not start"]), ...(broken ? [`the app reports: ${await page.locator("#cloud-badge").innerText()}`] : [])];
  });

  // Nothing else can be judged if the app does not even open.
  if (!failures.length) {
    await check("A live match can be scored", async () => {
      await startLiveMatch(page, server.url);
      await page.locator('[data-action="serve-ace"]').click();
      await page.locator("#appMain button", { hasText: /^Skip$/ }).click();
      await page.locator('[data-action="serve-ace"]').waitFor({ timeout: 15000 });
    });

    await check("Live-scoring buttons line up", async () => {
      const problems = [];
      for (const [width, height] of [[400, 880], [360, 760], [320, 640]]) {
        await page.setViewportSize({ width, height });
        problems.push(...layoutFailures(await measureColumns(page), `${width}x${height}`));
      }
      return problems;
    });

    await check("Saved data fits the cloud format", async () => {
      await page.waitForFunction(async () => {
        const db = await new Promise(resolve => { const r = indexedDB.open("tennis-tracker-cloud-v1"); r.onsuccess = () => resolve(r.result); });
        const state = await new Promise(resolve => { const r = db.transaction("state").objectStore("state").get("workspace"); r.onsuccess = () => resolve(r.result); });
        db.close();
        return state?.store?.matches?.some(match => (match.pointLog || []).length > 0);
      }, null, { timeout: 15000 });
      await page.evaluate(async () => {
        const { validateBackup } = await import("./cloud-core.js");
        const db = await new Promise(resolve => { const r = indexedDB.open("tennis-tracker-cloud-v1"); r.onsuccess = () => resolve(r.result); });
        const state = await new Promise(resolve => { const r = db.transaction("state").objectStore("state").get("workspace"); r.onsuccess = () => resolve(r.result); });
        db.close();
        validateBackup(state.store, state.store.version);
      });
    });

    await check("Cloud & backup is reachable from Settings", async () => {
      await page.setViewportSize({ width: 400, height: 880 });
      await page.goto(`${server.url}/TennisTracker582-4.html`, { waitUntil: "domcontentloaded" });
      await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator("#cloud-entry button").click({ timeout: 10000 });
      await page.locator("#cloud-panel[open]").waitFor({ timeout: 5000 });
    });

    await check("The offline worker installs", async () => {
      await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(registration => Boolean(registration?.active)), null, { timeout: 30000 });
    });
  }

  await check("No script errors", async () => scriptErrors.map(error => error.slice(0, 200)));
} finally {
  await browser.close();
  server.stop();
}

for (const name of passed) console.log(`ok: ${name}`);
for (const failure of failures) console.error(`FAIL: ${failure}`);
process.exit(failures.length ? 1 : 0);
