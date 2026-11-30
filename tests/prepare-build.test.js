import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrate, readBuild, stampBuild } from "../integrate.js";
import { APP_FILE, PublishError, SHELL_ASSETS, prepareBuild, readBuilds, shellHash } from "../scripts/prepare-build.js";

const root = new URL("..", import.meta.url);
const skeleton = readFileSync(new URL("./fixtures/pure-skeleton.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const liveBase = stampBuild(integrate(skeleton).html, 1);
const edit = (html, marker) => html.replace("<style>body { margin: 0; }</style>", `<style>body { margin: 0; } /* ${marker} */</style>`);

function repo(builds = [{ build: 1, parent: null }]) {
  const dir = mkdtempSync(join(tmpdir(), "tt-build-"));
  mkdirSync(join(dir, "icons"));
  for (const path of SHELL_ASSETS) writeFileSync(join(dir, path), `placeholder for ${path}`);
  writeFileSync(join(dir, APP_FILE), liveBase);
  writeFileSync(join(dir, "sw.js"), 'const VERSION = "v0";\n');
  writeFileSync(join(dir, "builds.json"), JSON.stringify(builds));
  return dir;
}

const publish = (dir, uploaded, options = {}) => prepareBuild({ dir, uploaded, now: new Date("2026-12-01T00:00:00Z"), ...options });

test("a changed file becomes the next stamped build with a content-derived worker version", () => {
  const dir = repo();
  const result = publish(dir, edit(liveBase, "bigger buttons"), { note: "Bigger buttons" });
  assert.equal(result.build, 2);
  assert.equal(readBuild(readFileSync(join(dir, APP_FILE), "utf8")), 2);
  assert.match(readFileSync(join(dir, "sw.js"), "utf8"), new RegExp(`const VERSION = "${result.version}";`));
  assert.match(result.version, /^b2-[0-9a-f]{12}$/);
  assert.deepEqual(readBuilds(dir).map(({ build, parent, note }) => ({ build, parent, note })),
    [{ build: 1, parent: null, note: undefined }, { build: 2, parent: 1, note: "Bigger buttons" }]);
  assert.ok(readFileSync(join(dir, APP_FILE), "utf8").includes("bigger buttons"));
});

test("the worker version changes whenever any public asset changes", () => {
  const dir = repo();
  const before = shellHash(dir);
  writeFileSync(join(dir, "cloud.css"), "changed");
  assert.notEqual(shellHash(dir), before);
  writeFileSync(join(dir, "cloud.css"), "placeholder for cloud.css");
  assert.equal(shellHash(dir), before);
});

test("line endings do not change the worker version", () => {
  const dir = repo();
  writeFileSync(join(dir, "cloud.js"), "one\ntwo\n");
  const unix = shellHash(dir);
  writeFileSync(join(dir, "cloud.js"), "one\r\ntwo\r\n");
  assert.equal(shellHash(dir), unix);
});

test("the list of hashed assets matches what the service worker precaches", () => {
  const source = readFileSync(new URL("sw.js", root), "utf8");
  const precached = [...source.match(/const ASSETS = \[([^\]]*)\]/)[1].matchAll(/"\.\/([^"]*)"/g)].map(match => match[1]).filter(Boolean);
  assert.deepEqual([...precached].sort(), [...SHELL_ASSETS].sort());
});

test("a chat that keeps editing its own earlier answer is not mistaken for an old file", () => {
  const dir = repo([{ build: 1, parent: null }, { build: 2, parent: 1 }]);
  assert.equal(publish(dir, edit(liveBase, "second edit from the same chat")).build, 3);
});

test("a file from an older build is refused with a clear way forward", () => {
  const dir = repo([{ build: 1, parent: null }, { build: 2, parent: 1 }, { build: 3, parent: 2 }]);
  const before = readFileSync(join(dir, APP_FILE), "utf8");
  assert.throws(() => publish(dir, edit(liveBase, "old chat")), error =>
    error instanceof PublishError && /build 1/.test(error.message) && /build 3/.test(error.message) && /Get current app file/.test(error.message));
  assert.equal(readFileSync(join(dir, APP_FILE), "utf8"), before, "nothing is written when a check fails");
});

test("an unstamped file needs explicit confirmation", () => {
  const dir = repo();
  const unstamped = edit(integrate(skeleton).html, "from the original download");
  assert.throws(() => publish(dir, unstamped), /does not say which version/);
  assert.equal(publish(dir, unstamped, { allowUnstamped: true }).build, 2);
});

test("a hook that ChatGPT dropped but can be restored is repaired and reported", () => {
  const dir = repo();
  const dropped = edit(liveBase, "x").replace(/^.*TT-CLOUD:save.*\n/m, "");
  const result = publish(dir, dropped);
  assert.deepEqual(result.restoredHooks, ["save-feed"]);
  assert.match(readFileSync(join(dir, APP_FILE), "utf8"), /window\.tennisCloud\?\.save\(serialized\)/);
});

test("a file whose cloud code cannot be restored is refused with a ready-to-paste request for ChatGPT", () => {
  const dir = repo();
  const broken = edit(liveBase, "x").replace(/^.*(TT-CLOUD:save|mirrorDeviceSnapshot).*\n/mg, "");
  assert.throws(() => publish(dir, broken), error => error instanceof PublishError
    && /save-feed/.test(error.message) && /TT-CLOUD/.test(error.message));
});

test("syntax errors and no-op uploads are refused", () => {
  const dir = repo();
  assert.throws(() => publish(dir, edit(liveBase, "x").replace("function playerById(id) {", "function playerById(id) {{{")), /syntax error/);
  assert.throws(() => publish(dir, liveBase), /nothing to publish/);
});

test("rolling back republishes an old file as a new build without the stale check", () => {
  const dir = repo([{ build: 1, parent: null }, { build: 2, parent: 1 }, { build: 3, parent: 2 }]);
  const result = publish(dir, liveBase, { rollback: true, note: "Restore of build 1" });
  assert.equal(result.build, 4);
  assert.equal(readBuilds(dir).at(-1).rollback, true);
});

test("a plain copy of the real app file can be republished through the pipeline", () => {
  const dir = mkdtempSync(join(tmpdir(), "tt-real-"));
  mkdirSync(join(dir, "icons"));
  for (const path of [...SHELL_ASSETS, "sw.js"]) cpSync(new URL(path, root), join(dir, path));
  const real = readFileSync(join(dir, APP_FILE), "utf8");
  const result = publish(dir, real.replace("<title>", "<title>[test] "));
  assert.equal(result.build, readBuild(real) + 1);
  assert.ok(readFileSync(join(dir, APP_FILE), "utf8").includes("[test] "));
});
