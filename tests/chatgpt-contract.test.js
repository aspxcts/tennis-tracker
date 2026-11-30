import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { integrate } from "../integrate.js";
import { INSTRUCTIONS, fixRequest } from "../chatgpt-contract.js";

const skeleton = readFileSync(new URL("./fixtures/pure-skeleton.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the ChatGPT instructions cover every rule the publish checks enforce", () => {
  assert.ok(INSTRUCTIONS.length < 3000, "short enough to paste");
  for (const rule of [/COMPLETE updated file/, /TT-CLOUD/, /tt-build/, /unique text "id"/, /"data:" or "blob:"/, /Export complete backup/, /<link> tags/]) {
    assert.match(INSTRUCTIONS, rule);
  }
});

test("the markers the integrator leaves in the file are covered by the instructions", () => {
  const markers = [...integrate(skeleton).html.matchAll(/TT-CLOUD:([\w-]+)/g)].map(match => match[1]);
  assert.ok(markers.length > 5, "the hooks are visibly marked for ChatGPT");
  assert.match(INSTRUCTIONS, /marked "TT-CLOUD"/);
});

test("a rejected publish produces a request ChatGPT can act on", () => {
  const request = fixRequest(["Cloud hook \"save-feed\" is missing.", "Script 1 has a syntax error."]);
  assert.match(request, /NOT published/);
  assert.match(request, /- Cloud hook "save-feed" is missing\./);
  assert.match(request, /- Script 1 has a syntax error\./);
  assert.match(request, /COMPLETE updated file/);
});
