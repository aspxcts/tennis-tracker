import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const repoRoot = resolve(import.meta.dirname, "..", "..");
const candidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].filter(Boolean);

export function findBrowser() {
  return candidates.find(path => existsSync(path));
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

export async function startServer({ root } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ["scripts/serve.js"], {
    cwd: repoRoot, env: { ...process.env, PORT: String(port), ...(root ? { TT_ROOT: root } : {}) }, stdio: ["ignore", "pipe", "inherit"]
  });
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error("Local server did not start.")), 15000);
    child.once("exit", code => reject(new Error(`Local server exited early (${code}).`)));
    child.stdout.on("data", chunk => {
      if (String(chunk).includes("Tennis Tracker:")) { clearTimeout(timer); resolveReady(); }
    });
  });
  return { url: `http://127.0.0.1:${port}`, stop: () => child.kill() };
}

export async function launchBrowser() {
  const executablePath = findBrowser();
  if (!executablePath) throw new Error("No Chrome/Edge found. Set CHROME_PATH to a Chromium-based browser.");
  return chromium.launch({ executablePath, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
}

// Drives the real setup screens into the live Basic-depth service screen.
export async function startLiveMatch(page, url, path = "/TennisTracker582-4.html") {
  await page.goto(`${url}${path}`, { waitUntil: "domcontentloaded" });
  await page.locator("#appShell:not([inert])").waitFor({ timeout: 60000 });
  await page.getByRole("button", { name: /Track match/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: /^Basic / }).click();
  await page.getByRole("button", { name: "Choose server", exact: true }).click();
  await page.getByRole("button", { name: /Player 1 is serving/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.locator(".fixed-service-grid").waitFor({ timeout: 15000 });
}
