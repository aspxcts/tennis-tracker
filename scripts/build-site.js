// Usage: node scripts/build-site.js <outDir>
// Copies only the public app files into the folder GitHub Pages publishes.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SHELL_ASSETS } from "./prepare-build.js";

const root = resolve(import.meta.dirname, "..");
export const SITE_FILES = [...SHELL_ASSETS, "sw.js", "builds.json"];

export function buildSite(outDir, from = root) {
  rmSync(outDir, { recursive: true, force: true });
  for (const path of SITE_FILES) {
    if (!existsSync(join(from, path))) {
      if (path === "builds.json") continue;
      throw new Error(`Missing public file: ${path}`);
    }
    mkdirSync(dirname(join(outDir, path)), { recursive: true });
    cpSync(join(from, path), join(outDir, path));
  }
  writeFileSync(join(outDir, ".nojekyll"), "");
  return SITE_FILES.filter(path => existsSync(join(outDir, path)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = process.argv[2];
  if (!out) {
    console.error("Usage: node scripts/build-site.js <outDir>");
    process.exit(2);
  }
  console.log(`Built ${buildSite(resolve(out)).length} public files into ${out}`);
}
