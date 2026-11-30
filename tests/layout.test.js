import test from "node:test";
import assert from "node:assert/strict";
import { findBrowser, launchBrowser, startServer, startLiveMatch } from "./helpers/browser.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;
const widths = [320, 360, 390, 412, 430, 500, 640, 768];
const heights = [640, 760, 880];
const fontScales = ["100%", "130%"];

async function measureColumns(page) {
  return page.evaluate(() => {
    const columns = [...document.querySelectorAll(".fixed-service-grid > .fixed-service-column")];
    const rect = element => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };
    };
    return {
      columns: columns.map(column => [...column.children].map(rect)),
      clipped: [...document.querySelectorAll(".fixed-service-grid button, .fixed-service-grid .fixed-service-label")]
        .filter(element => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
        .map(element => element.textContent.trim().replace(/\s+/g, " ")),
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth
    };
  });
}

test("point history editor columns stay on shared rows", { skip, timeout: 240000 }, async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 880 } });
    await startLiveMatch(page, server.url);
    await page.locator('[data-action="serve-ace"]').click();
    await page.locator("#appMain button", { hasText: /^Skip$/ }).click();
    await page.locator('[data-action="serve-ace"]').waitFor();
    // Swiping right walks back from the next point into the logged point's Service step.
    for (let swipe = 0; swipe < 3; swipe += 1) {
      await page.evaluate(() => {
        const target = document.querySelector(".swipe-surface");
        const touch = x => new Touch({ identifier: 1, target, clientX: x, clientY: 400 });
        const fire = (type, x) => target.dispatchEvent(new TouchEvent(type, {
          bubbles: true, cancelable: true, changedTouches: [touch(x)], touches: type === "touchend" ? [] : [touch(x)]
        }));
        fire("touchstart", 80);
        fire("touchend", 260);
      });
      await page.waitForTimeout(250);
    }
    await page.locator(".history-service-grid").waitFor({ timeout: 5000 });
    const failures = [];
    for (const fontScale of fontScales) {
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale; }, fontScale);
      for (const width of [320, 390, 500, 768]) {
        await page.setViewportSize({ width, height: 880 });
        const { columns, clipped } = await measureColumns(page);
        columns[0].forEach((left, row) => {
          const right = columns[1][row];
          if (Math.abs(left.top - right.top) > 0.5 || Math.abs(left.bottom - right.bottom) > 0.5) {
            failures.push(`${width} @${fontScale}: history row ${row} is offset by ${(right.top - left.top).toFixed(1)}px`);
          }
        });
        if (clipped.length) failures.push(`${width} @${fontScale}: clipped text: ${clipped.join(", ")}`);
      }
    }
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
    server.stop();
  }
});

test("live scoring buttons stay on shared rows at phone sizes and larger text", { skip, timeout: 240000 }, async () => {
  const server = await startServer();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 880 } });
    await startLiveMatch(page, server.url);
    const failures = [];
    for (const fontScale of fontScales) {
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale; }, fontScale);
      for (const height of heights) {
        for (const width of widths) {
          await page.setViewportSize({ width, height });
          const { columns, clipped, pageOverflow } = await measureColumns(page);
          const label = `${width}x${height} @${fontScale}`;
          if (columns.length !== 2 || columns[0].length !== columns[1].length) {
            failures.push(`${label}: columns are not comparable`);
            continue;
          }
          columns[0].forEach((left, row) => {
            const right = columns[1][row];
            if (Math.abs(left.top - right.top) > 0.5 || Math.abs(left.bottom - right.bottom) > 0.5) {
              failures.push(`${label}: row ${row} is offset by ${(right.top - left.top).toFixed(1)}px top / ${(right.bottom - left.bottom).toFixed(1)}px bottom`);
            }
          });
          if (clipped.length) failures.push(`${label}: clipped text: ${clipped.join(", ")}`);
          if (pageOverflow) failures.push(`${label}: page scrolls sideways`);
        }
      }
    }
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
    server.stop();
  }
});
