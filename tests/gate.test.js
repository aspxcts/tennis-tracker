import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_FILE, SHELL_ASSETS } from "../scripts/prepare-build.js";
import { findBrowser } from "./helpers/browser.js";

const skip = !findBrowser() && !process.env.CI ? "No local Chrome/Edge found." : false;
const repo = new URL("..", import.meta.url);

function appCopy(change) {
  const dir = mkdtempSync(join(tmpdir(), "tt-gate-"));
  mkdirSync(join(dir, "icons"));
  for (const path of [...SHELL_ASSETS, "sw.js"]) cpSync(new URL(path, repo), join(dir, path));
  change?.(path => readFileSync(join(dir, path), "utf8"), (path, text) => writeFileSync(join(dir, path), text));
  return dir;
}

function gate(dir) {
  const run = spawnSync(process.execPath, ["scripts/gate.js", dir], { cwd: new URL(".", repo), encoding: "utf8", timeout: 180000 });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const damage = {
  "the layout patch is lost": {
    expect: /FAIL: Live-scoring buttons line up/,
    change: (read, write) => write("cloud.css", read("cloud.css").replace(/\/\* Layout patches[\s\S]*$/, ""))
  },
  "ChatGPT stores a list of records without ids": {
    expect: /FAIL: Saved data fits the cloud format: .*A record in badList has a missing or invalid ID/,
    change: (read, write) => write(APP_FILE, read(APP_FILE).replace("window.tennisCloud?.save(serialized);",
      `window.tennisCloud?.save(serialized.replace('"matches":', '"badList":[{"name":"no id"}],"matches":'));`))
  },
  "the Settings screen loses its anchor for the Cloud & backup row": {
    expect: /FAIL: Cloud & backup is reachable from Settings/,
    change: (read, write) => write(APP_FILE, read(APP_FILE).replace('data-action="export-all">Export complete backup', 'data-action="export-everything">Export complete backup'))
  },
  "the app throws while starting": {
    expect: /FAIL: The app opens/,
    change: (read, write) => write(APP_FILE, read(APP_FILE).replace(/applyCompletedMatchGuards\(\);\r?\n/, 'applyCompletedMatchGuards();\n    throw new Error("boom");\n'))
  }
};

test("the gate passes an untouched build", { skip, timeout: 240000 }, () => {
  const result = gate(appCopy());
  assert.equal(result.status, 0, result.output);
});

for (const [name, { expect, change }] of Object.entries(damage)) {
  test(`the gate blocks a build where ${name}`, { skip, timeout: 240000 }, () => {
    const result = gate(appCopy(change));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, expect);
  });
}
