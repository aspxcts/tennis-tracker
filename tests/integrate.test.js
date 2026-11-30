import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { HOOKS, integrate, inspect, checkSyntax, readBuild, stampBuild } from "../integrate.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const skeleton = read("./fixtures/pure-skeleton.html").replace(/\r\n/g, "\n");

test("a plain ChatGPT file gets every hook, still parses, and integrates idempotently", () => {
  const first = integrate(skeleton);
  assert.equal(first.ok, true, first.errors.join("\n"));
  assert.deepEqual(first.warnings, []);
  assert.ok(first.hooks.every(hook => hook.status === "applied"));
  assert.deepEqual(checkSyntax(first.html), []);
  const second = integrate(first.html);
  assert.equal(second.html, first.html);
  assert.ok(second.hooks.every(hook => hook.status === "present"));
  assert.equal(inspect(first.html).ok, true);
  assert.equal(inspect(skeleton).ok, false);
});

test("completed-match saves are awaited and their callers made async", () => {
  const { html } = integrate(skeleton);
  assert.match(html, /async function persistCompletedMatchAuthoritatively\(/);
  for (const name of ["finishStoredLiveMatch", "confirmEndDrill", "confirmFinish"]) {
    assert.match(html, new RegExp(`async function ${name}\\(`));
  }
  assert.equal((html.match(/await persistCompletedMatchAuthoritatively\(/g) || []).length, 3);
});

const removals = {
  "head-links": text => text.replace("</head>", ""),
  "shell-inert": text => text.replace('<div id="appShell"', '<div id="shell"'),
  "async-main": text => text.replace('(() => {\n  "use strict";', '(function () {\n  "use strict";'),
  "transition-flag": text => text.replace("let store;", "let storage;"),
  "save-feed": text => text.replace('mirrorDeviceSnapshot("store", serialized);', "keepCopy(serialized);"),
  "save-guard": text => text.replace("function persistEverythingOnDevice() {", "function persistAll() {"),
  "completed-async": text => text.replace("function persistCompletedMatchAuthoritatively(match) {", "function persistCompleted(match) {"),
  "completed-verify": text => text.replace(/return !!\(primarySaved[^\n]*/, "return true;"),
  "completed-await": text => text.replace('"use strict";', '"use strict";\n  persistCompletedMatchAuthoritatively(null);'),
  "import-route": text => text.replace("function importBackup(file) {", "function importFromFile(file) {"),
  connect: text => text.replace("applyCompletedMatchGuards();", "applyGuards();"),
  "shell-ready": text => text.replace(/render\(\);(\s*\} catch \(error\) \{\s*console\.error\("Tennis Tracker startup)/, "renderAll();$1"),
  recovery: text => text.replace("App recovery", "Oops")
};

test("every essential hook that cannot be restored is reported by name and blocks publishing", () => {
  assert.deepEqual(Object.keys(removals).sort(), HOOKS.filter(hook => hook.essential).map(hook => hook.id).sort());
  for (const [id, damage] of Object.entries(removals)) {
    const damaged = damage(skeleton);
    assert.notEqual(damaged, skeleton, `${id}: the test damage changed nothing`);
    const result = integrate(damaged);
    assert.equal(result.ok, false, `${id} should block`);
    assert.ok(result.errors.some(error => error.includes(`"${id}"`)), `${id} should be named in: ${result.errors.join(" | ")}`);
  }
});

test("courtesy hooks that cannot be restored only warn", () => {
  const damaged = skeleton.replace("Delete all players, matches, and settings", "Remove everything");
  const result = integrate(damaged);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some(warning => warning.includes('"reset-warning"')));
});

test("a partly integrated file is repaired without duplicating the hooks that survived", () => {
  const complete = integrate(skeleton).html;
  const damaged = complete.split("\n").filter(line => !line.includes("TT-CLOUD:save")).join("\n");
  assert.equal(inspect(damaged).hooks.find(hook => hook.id === "save-feed").status, "missing");
  const repaired = integrate(damaged);
  assert.deepEqual(repaired.hooks.filter(hook => hook.status === "applied").map(hook => hook.id), ["save-feed"]);
  assert.equal(repaired.html, complete);
});

test("Windows line endings are accepted and normalised", () => {
  const result = integrate(skeleton.replace(/\n/g, "\r\n"));
  assert.equal(result.ok, true);
  assert.ok(!result.html.includes("\r"));
});

test("syntax slips are caught before they ship a blank app", () => {
  assert.deepEqual(checkSyntax("<script>const ok = 1;</script>"), []);
  assert.match(checkSyntax("<script>function (</script>")[0], /syntax error/);
  assert.match(checkSyntax("<p>no script</p>")[0], /no inline script/);
});

test("build stamps round-trip and are never duplicated", () => {
  assert.equal(readBuild(skeleton), null);
  const stamped = stampBuild(skeleton, 7);
  assert.equal(readBuild(stamped), 7);
  const restamped = stampBuild(stamped, 8);
  assert.equal(readBuild(restamped), 8);
  assert.equal(restamped.match(/tt-build/g).length, 1);
});

test("the published app file has every hook and parses", () => {
  const html = read("../TennisTracker582-4.html");
  const report = inspect(html);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(checkSyntax(html), []);
});

const originalPath = process.env.TT_ORIGINAL_HTML;
test("the original ChatGPT file integrates to exactly the published file", { skip: !originalPath || !existsSync(originalPath) }, () => {
  const published = read("../TennisTracker582-4.html").replace(/<meta name="tt-build"[^>]*>\n?/, "");
  const result = integrate(readFileSync(originalPath, "utf8"));
  assert.equal(result.ok, true);
  assert.equal(result.html === published.replace(/\n  <meta name="tt-build" content="\d+" \/>/, ""), true);
});
