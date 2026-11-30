// Usage: node scripts/integrate.js <input.html> [output.html]
// Verifies or restores the cloud/offline hooks in a complete Tennis Tracker HTML file.
import { readFileSync, writeFileSync } from "node:fs";
import { integrate, checkSyntax } from "../integrate.js";

const [input, output] = process.argv.slice(2);
if (!input) {
  console.error("Usage: node scripts/integrate.js <input.html> [output.html]");
  process.exit(2);
}

const result = integrate(readFileSync(input, "utf8"));
const count = status => result.hooks.filter(hook => hook.status === status).length;
console.log(`Hooks: ${count("present")} already present, ${count("applied")} restored, ${count("failed")} failed.`);
for (const hook of result.hooks.filter(hook => hook.status === "applied")) console.log(`  restored: ${hook.id}`);
for (const warning of result.warnings) console.warn(`warning: ${warning}`);

const problems = [...result.errors, ...(result.ok ? checkSyntax(result.html) : [])];
if (problems.length) {
  for (const problem of problems) console.error(`error: ${problem}`);
  process.exit(1);
}
if (output) {
  writeFileSync(output, result.html);
  console.log(`Wrote ${output}`);
}
