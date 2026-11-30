import test from "node:test";
import assert from "node:assert/strict";
import { findBrowser, launchBrowser, startServer, startLiveMatch } from "./helpers/browser.js";
import { layoutFailures, measureColumns, swipeBack } from "./helpers/layout.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;
const widths = [320, 360, 390, 412, 430, 500, 640, 768];
const heights = [640, 760, 880];
const fontScales = ["100%", "130%"];
// Verdana (or DejaVu Sans where it is missing) is much wider than Android's Roboto, so a layout
// that holds with it holds on every phone, whatever fonts the machine running the test has.
const WIDE_FONT = 'html.wide-font, html.wide-font * { font-family: Verdana, "DejaVu Sans", sans-serif !important; }';

async function sweep(page, sizes) {
  const failures = [];
  await page.addStyleTag({ content: WIDE_FONT });
  for (const wide of [false, true]) {
    await page.evaluate(on => document.documentElement.classList.toggle("wide-font", on), wide);
    for (const fontScale of fontScales) {
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale; }, fontScale);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        failures.push(...layoutFailures(await measureColumns(page), `${width}x${height} @${fontScale}${wide ? " wide font" : ""}`));
      }
    }
  }
  return failures;
}

async function withLiveMatch(run) {
  const server = await startServer();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 880 } });
    await startLiveMatch(page, server.url);
    await run(page);
  } finally {
    await browser.close();
    server.stop();
  }
}

test("live scoring buttons stay on shared rows at phone sizes and larger text", { skip, timeout: 240000 }, async () => {
  await withLiveMatch(async page => {
    assert.deepEqual(await sweep(page, heights.flatMap(height => widths.map(width => [width, height]))), []);
  });
});

test("point history editor columns stay on shared rows", { skip, timeout: 240000 }, async () => {
  await withLiveMatch(async page => {
    await page.locator('[data-action="serve-ace"]').click();
    await page.locator("#appMain button", { hasText: /^Skip$/ }).click();
    await page.locator('[data-action="serve-ace"]').waitFor();
    await swipeBack(page, 3);
    await page.locator(".history-service-grid").waitFor({ timeout: 5000 });
    assert.deepEqual(await sweep(page, [320, 390, 500, 768].map(width => [width, 880])), []);
  });
});
