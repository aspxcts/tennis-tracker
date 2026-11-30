import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync, cpSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { validateSourceUrl } from "../scripts/fetch-upload.js";
import { SITE_FILES, buildSite } from "../scripts/build-site.js";
import { expectedVersion } from "../scripts/refresh-sw-version.js";

const root = new URL("..", import.meta.url);
const workflows = Object.fromEntries(["publish", "deploy", "ci"].map(name =>
  [name, parse(readFileSync(new URL(`.github/workflows/${name}.yml`, root), "utf8"))]));
const steps = Object.values(workflows).flatMap(workflow => Object.values(workflow.jobs).flatMap(job => job.steps ?? []));

test("workflow inputs reach shell scripts only through environment variables", () => {
  for (const step of steps.filter(step => step.run)) {
    assert.ok(!step.run.includes("${{"), `expression interpolated into a shell script: ${step.run.slice(0, 80)}`);
  }
});

test("workflows use only first-party actions and request minimal permissions", () => {
  for (const workflow of Object.values(workflows)) {
    for (const job of Object.values(workflow.jobs)) {
      for (const use of [job.uses, ...(job.steps ?? []).map(step => step.uses)].filter(Boolean)) {
        assert.match(use, /^(actions\/[\w-]+@v\d+|\.\/\.github\/workflows\/[\w-]+\.yml)$/, use);
      }
    }
  }
  assert.deepEqual(workflows.ci.permissions, { contents: "read" });
  assert.deepEqual(workflows.publish.permissions, { contents: "write" });
  assert.deepEqual(workflows.publish.jobs.deploy.permissions, { actions: "read", contents: "read", pages: "write", "id-token": "write" });
  assert.deepEqual(workflows.deploy.permissions, { actions: "read", contents: "read", pages: "write", "id-token": "write" });
});

test("the deploy waits for GitHub to list the site artifact before deploying it", () => {
  const names = workflows.deploy.jobs.deploy.steps.map(step => step.name ?? step.uses);
  assert.ok(names.indexOf("Wait until the artifact is listed") > names.indexOf("actions/upload-pages-artifact@v4"));
  assert.ok(names.indexOf("Wait until the artifact is listed") < names.indexOf("actions/deploy-pages@v4"));
});

test("publishing is serialised, dispatch-only, and checks before committing", () => {
  assert.deepEqual(Object.keys(workflows.publish.on), ["workflow_dispatch"]);
  assert.equal(workflows.publish.concurrency["cancel-in-progress"], false);
  const names = workflows.publish.jobs.publish.steps.map(step => step.name ?? step.uses);
  const order = ["Fetch the file", "Prepare the build", "Check the app in a browser", "Run the test suite", "Commit and tag the build"].map(name => names.indexOf(name));
  assert.ok(order.every(index => index >= 0), `missing step in ${names}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "commit must come after every check");
  assert.equal(workflows.publish.jobs.deploy.needs, "publish");
});

test("only a signed link to this project's app-inbox bucket can be fetched", () => {
  const host = new URL(config.supabaseUrl).host;
  const id = "0b0c1d2e-3f40-4152-8364-758697a8b9ca";
  const good = `https://${host}/storage/v1/object/sign/app-inbox/${id}/${id}.html.gz?token=abc.def-123`;
  assert.equal(validateSourceUrl(good), good);
  for (const bad of [
    good.replace("https", "http"),
    good.replace(host, "evil.example"),
    good.replace("app-inbox", "other"),
    good.replace(`/${id}.html.gz`, "/../../secret.html.gz"),
    `${good}&download=1`,
    "", undefined
  ]) assert.throws(() => validateSourceUrl(bad), /signed link/);
});

test("the published site contains only public app files", () => {
  const source = mkdtempSync(join(tmpdir(), "tt-site-src-"));
  mkdirSync(join(source, "icons"));
  for (const path of SITE_FILES.filter(path => path !== "builds.json")) cpSync(new URL(path, root), join(source, path));
  for (const secret of ["tennis-stat-tracker-backup-2026.json", "package.json", ".env"]) writeFileSync(join(source, secret), "private");
  const out = join(mkdtempSync(join(tmpdir(), "tt-site-out-")), "_site");
  buildSite(out, source);
  const listing = (dir, prefix = "") => readdirSync(dir).flatMap(name =>
    statSync(join(dir, name)).isDirectory() ? listing(join(dir, name), `${prefix}${name}/`) : [`${prefix}${name}`]);
  assert.deepEqual(listing(out).sort(), [...SITE_FILES.filter(path => path !== "builds.json"), ".nojekyll"].sort());
});

test("a missing public file stops the site build instead of publishing a broken app", () => {
  const empty = mkdtempSync(join(tmpdir(), "tt-site-empty-"));
  assert.throws(() => buildSite(join(empty, "_site"), empty), /Missing public file/);
});

test("the service worker version matches the public files, so phones notice every change", () => {
  const actual = /const VERSION = "([^"]*)";/.exec(readFileSync(new URL("sw.js", root), "utf8"))[1];
  assert.equal(actual, expectedVersion(fileURLToPath(root)), "run `npm run sw-version` after changing a public file");
});
