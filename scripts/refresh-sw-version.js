// Usage: npm run sw-version
// Sets the service worker's VERSION from the current build number and a hash of the public files,
// exactly as the publish step does. Run it after changing any public file by hand; a test fails
// until it has been run, because phones only notice an update when this string changes.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readBuild } from "../integrate.js";
import { APP_FILE, setServiceWorkerVersion, shellHash } from "./prepare-build.js";

export const expectedVersion = dir => `b${readBuild(readFileSync(join(dir, APP_FILE), "utf8")) ?? 0}-${shellHash(dir).slice(0, 12)}`;

const dir = resolve(import.meta.dirname, "..");
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const version = expectedVersion(dir);
  writeFileSync(join(dir, "sw.js"), setServiceWorkerVersion(readFileSync(join(dir, "sw.js"), "utf8"), version));
  console.log(`sw.js VERSION = ${version}`);
}
