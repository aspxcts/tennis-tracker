// Usage: node scripts/prepare-build.js <uploaded.html> [--allow-unstamped] [--rollback] [--note "text"]
// Turns a file from ChatGPT into the next published build inside the current directory:
// re-applies the cloud hooks, checks syntax and that it descends from the live app, stamps the
// build, derives the service-worker version from the shell assets, and records builds.json.
// Nothing is written unless every check passes.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { integrate, checkSyntax, lineageProblem, readBuild, stampBuild } from "../integrate.js";

export const APP_FILE = "TennisTracker582-4.html";
// Everything the service worker precaches, except sw.js itself (it carries the version).
export const SHELL_ASSETS = [
  "index.html", APP_FILE, "cloud.js", "cloud-core.js", "cloud.css", "config.js", "integrate.js", "chatgpt-contract.js",
  "update-ui.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"
];
const sha256 = value => createHash("sha256").update(value).digest("hex");

// Errors the coach can act on; everything else is a genuine bug and should surface as one.
export class PublishError extends Error {}

export function shellHash(dir) {
  // Line endings differ between a Windows checkout and the repository; the content is what matters.
  const parts = SHELL_ASSETS.map(path => {
    const bytes = readFileSync(join(dir, path));
    const content = path.endsWith(".png") ? bytes : Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"));
    return `${path}\0${sha256(content)}`;
  });
  return sha256(parts.join("\n"));
}

export function setServiceWorkerVersion(source, version) {
  if (!/const VERSION = "[^"]*";/.test(source)) throw new Error("sw.js has no VERSION constant.");
  return source.replace(/const VERSION = "[^"]*";/, `const VERSION = "${version}";`);
}

export function readBuilds(dir) {
  const path = join(dir, "builds.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
}

const withoutStamp = html => html.replace(/\n?[ \t]*<meta name="tt-build"[^>]*>/, "");

function describeHookProblems(errors) {
  return `${errors.join(" ")} ChatGPT removed or changed code the cloud features depend on. Ask it to restore every line marked "TT-CLOUD" exactly as it was in the file you gave it, and to leave those lines alone.`;
}

export function prepareBuild({ dir, uploaded, allowUnstamped = false, rollback = false, note = "", now = new Date() }) {
  const builds = readBuilds(dir);
  const liveHtml = readFileSync(join(dir, APP_FILE), "utf8");
  const live = builds.at(-1) ?? { build: readBuild(liveHtml) ?? 0, parent: null };

  const integrated = integrate(uploaded);
  if (!integrated.ok) throw new PublishError(describeHookProblems(integrated.errors));
  const syntax = checkSyntax(integrated.html);
  if (syntax.length) {
    throw new PublishError(`${syntax.join(" ")} The app would not start. Ask ChatGPT to fix the error and give you the whole file again.`);
  }

  if (!rollback) {
    const stamp = readBuild(uploaded);
    const lineage = lineageProblem(stamp, live, { allowUnstamped });
    if (lineage) throw new PublishError(lineage);
    if (withoutStamp(integrated.html) === withoutStamp(liveHtml)) {
      throw new PublishError("This file is identical to the live app, so there is nothing to publish.");
    }
  }

  const build = live.build + 1;
  const html = stampBuild(integrated.html, build);
  const parent = readBuild(uploaded);
  writeFileSync(join(dir, APP_FILE), html);
  const version = `b${build}-${shellHash(dir).slice(0, 12)}`;
  writeFileSync(join(dir, "sw.js"), setServiceWorkerVersion(readFileSync(join(dir, "sw.js"), "utf8"), version));
  const entry = {
    build, parent, publishedAt: now.toISOString(), sha256: sha256(html), bytes: Buffer.byteLength(html),
    ...(note ? { note: note.slice(0, 200) } : {}), ...(rollback ? { rollback: true } : {})
  };
  writeFileSync(join(dir, "builds.json"), `${JSON.stringify([...builds, entry].slice(-100), null, 2)}\n`);
  return { build, parent, version, restoredHooks: integrated.hooks.filter(hook => hook.status === "applied").map(hook => hook.id), warnings: integrated.warnings };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const input = args.find(arg => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--note");
  const note = args.includes("--note") ? args[args.indexOf("--note") + 1] : "";
  if (!input) {
    console.error('Usage: node scripts/prepare-build.js <uploaded.html> [--allow-unstamped] [--rollback] [--note "text"]');
    process.exit(2);
  }
  try {
    const result = prepareBuild({
      dir: resolve("."), uploaded: readFileSync(input, "utf8"), note,
      allowUnstamped: args.includes("--allow-unstamped"), rollback: args.includes("--rollback")
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    if (!(error instanceof PublishError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
