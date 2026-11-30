// Fetches the file the coach uploaded (or an old build for a rollback) into ./upload.html.
// Reads SOURCE_URL / RESTORE_BUILD from the environment, never from interpolated shell text.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { config } from "../config.js";
import { APP_FILE } from "./prepare-build.js";

const MAX_BYTES = 40 * 1024 * 1024;
const host = new URL(config.supabaseUrl).host.replace(/\./g, "\\.");
const SIGNED_URL = new RegExp(`^https://${host}/storage/v1/object/sign/app-inbox/[0-9a-f-]{36}/[0-9a-f-]{36}\\.html\\.gz\\?token=[\\w.-]+$`);

export function validateSourceUrl(url) {
  if (!SIGNED_URL.test(url ?? "")) throw new Error("The upload link is not a signed link to this project's app-inbox storage.");
  return url;
}

export async function main(env = process.env) {
  if (env.RESTORE_BUILD) {
    if (!/^\d{1,6}$/.test(env.RESTORE_BUILD)) throw new Error("The build to restore must be a number.");
    writeFileSync("upload.html", execFileSync("git", ["show", `build-${env.RESTORE_BUILD}:${APP_FILE}`], { maxBuffer: MAX_BYTES }));
    return `Restoring build ${env.RESTORE_BUILD}.`;
  }
  const response = await fetch(validateSourceUrl(env.SOURCE_URL));
  if (!response.ok) throw new Error(`The uploaded file could not be downloaded (HTTP ${response.status}); it may have expired. Publish again.`);
  const compressed = Buffer.from(await response.arrayBuffer());
  if (compressed.length > MAX_BYTES) throw new Error("The uploaded file is larger than 40 MB.");
  const html = gunzipSync(compressed, { maxOutputLength: MAX_BYTES * 2 });
  writeFileSync("upload.html", html);
  return `Downloaded ${html.length} bytes.`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(console.log, error => {
    console.error(error.message);
    process.exit(1);
  });
}
