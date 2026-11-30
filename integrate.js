// Verifies or re-applies the cloud/offline integration on a complete Tennis Tracker HTML file.
// ChatGPT returns whole files, so every hook is found by a small whitespace-tolerant anchor and
// is safe to apply twice. Pure functions only: this runs in the browser preflight, in Node
// scripts, and in CI.

const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Tokens must appear in order, separated by any whitespace, so re-indented code still matches.
const anchor = (...tokens) => new RegExp(tokens.map(escapeRe).join("\\s*"));

class HookError extends Error {}

function only(html, pattern) {
  const match = pattern.exec(html);
  if (!match) throw new HookError("the code this hook attaches to was not found");
  const again = new RegExp(pattern.source, "g");
  again.lastIndex = match.index + Math.max(1, match[0].length);
  if (again.exec(html)) throw new HookError("the code this hook attaches to appears more than once");
  return match;
}

const lineStart = (html, index) => html.lastIndexOf("\n", index - 1) + 1;
const indentAt = (html, index) => /^[ \t]*/.exec(html.slice(lineStart(html, index), lineStart(html, index) + 200))[0];
const indentBlock = (text, indent) => text.split("\n").map(line => (line ? indent + line : line)).join("\n");

function insertBefore(html, pattern, text, extra = "") {
  const match = only(html, pattern);
  const at = lineStart(html, match.index);
  return `${html.slice(0, at)}${indentBlock(text, indentAt(html, match.index) + extra)}\n${html.slice(at)}`;
}

function insertAfter(html, pattern, text, extra = "") {
  const match = only(html, pattern);
  const eol = html.indexOf("\n", match.index + match[0].length);
  const at = eol < 0 ? html.length : eol + 1;
  return `${html.slice(0, at)}${indentBlock(text, indentAt(html, match.index) + extra)}\n${html.slice(at)}`;
}

function replaceOnce(html, pattern, replacement) {
  const match = only(html, pattern);
  const text = typeof replacement === "function" ? replacement(match[0]) : replacement;
  return html.slice(0, match.index) + text + html.slice(match.index + match[0].length);
}

// A call to the (now asynchronous) completed-match saver must be awaited by an async caller.
function unawaitedCompletedSaves(html) {
  const calls = /persistCompletedMatchAuthoritatively\(/g;
  const found = [];
  for (let match; (match = calls.exec(html));) {
    const before = html.slice(Math.max(0, match.index - 16), match.index);
    if (/function\s+$/.test(before) || /await\s+$/.test(before)) continue;
    found.push(match.index);
  }
  return found;
}

function awaitCompletedSaves(html) {
  const edits = new Map();
  for (const index of unawaitedCompletedSaves(html)) {
    edits.set(index, "await ");
    const start = Math.max(0, index - 30000);
    const declaration = [...html.slice(start, index).matchAll(/(^|\n)([ \t]*)(async\s+)?function\s+[\w$]+\s*\(/g)].pop();
    if (!declaration) throw new HookError("a caller could not be matched to its enclosing function");
    if (!declaration[3]) edits.set(start + declaration.index + declaration[1].length + declaration[2].length, "async ");
  }
  let result = html;
  for (const [index, text] of [...edits].sort((a, b) => b[0] - a[0])) result = result.slice(0, index) + text + result.slice(index);
  return result;
}

const CONNECT = [
  '// TT-CLOUD:connect begin',
  'if (location.protocol !== "file:") {',
  '  const cloud = await import("./cloud.js");',
  '  await cloud.connect({',
  '    version: APP_VERSION,',
  '    getStore: () => store,',
  '    prepare: data => normalizeStore(data),',
  '    flush: persistEverythingOnDevice,',
  '    freeze: frozen => {',
  '      cloudTransition = frozen;',
  '      $("appShell").inert = frozen;',
  '      $("modalRoot").inert = frozen;',
  '    },',
  '    canReplace: () => ["home", "settings"].includes(state.screen)',
  '      && !$("modalRoot").children.length',
  '      && !document.activeElement?.matches("#appMain input, #appMain textarea, #appMain select"),',
  '    replace: data => {',
  '      store = normalizeStore(data);',
  '      if (state.currentMatch) state.currentMatch = deepClone(getMatch(state.currentMatch.id) || null);',
  '      render();',
  '    }',
  '  });',
  '  if ("serviceWorker" in navigator) {',
  '    navigator.serviceWorker.register("./sw.js").catch(error => {',
  '      console.error("Offline app installation failed", error);',
  '      showToast(`Offline app installation failed: ${error.message}. Stay online and reload to retry.`);',
  '    });',
  '  }',
  '}',
  '// TT-CLOUD:connect end'
].join("\n");

const RECOVERY_PAGE = '    if (main) main.innerHTML = `<div class="screen-stack"><section class="card card-pad"><h2 class="section-title">App recovery</h2><p class="subtle">${escapeHtml(error.message || "The app could not open its saved workspace.")}</p><p>Your existing device database has not been replaced with a fresh workspace. Resolve the error before continuing.</p><button class="btn btn-primary" type="button" onclick="location.reload()">Reload app</button><button id="recoveryExport" class="btn btn-secondary" type="button">Export currently loaded data</button></section></div>`;';

const RECOVERY_TAIL = [
  '$("recoveryExport")?.addEventListener("click", exportAll); // TT-CLOUD:recovery begin',
  'const cloudBadge = $("cloud-badge");',
  'if (cloudBadge) {',
  '  cloudBadge.textContent = "Cloud unavailable: resolve the startup error";',
  '  cloudBadge.disabled = true;',
  '}',
  '$("appShell").inert = false;',
  'cloudTransition = true; // TT-CLOUD:recovery end'
].join("\n");

const MEDIA_TACTICAL = '<p class="small subtle">Recorded and uploaded media is saved only on this device, not backed up or transferred. Text notes and external video links can sync.</p>';
const MEDIA_TECHNICAL = '<p class="small subtle">Videos and audio are saved only on this device, not backed up or transferred. Saved text notes and transcripts can sync.</p>';

const CLEAR_WARNING = [
  'const warning = window.tennisCloud // TT-CLOUD:reset-warning',
  '  ? "Reset all players, matches, and settings on this device? If linked, deletions will also sync to the cloud. Export a complete backup first. This cannot be undone."',
  '  : "Delete all players, matches, and settings from this device? This cannot be undone.";',
  'if (!confirm(warning)) return;'
].join("\n");

const CLEAR_ORIGINAL = /if \(!confirm\("Delete all players, matches, and settings from this device\? This cannot be undone\."\)\) return;/;
const TOAST_ORIGINAL = /showToast\("All app data cleared\."\);/;

// essential hooks protect the coach's data or sync; the rest are courtesy messages.
export const HOOKS = [
  {
    id: "head-links", essential: true, label: "manifest, icon and cloud stylesheet links in <head>",
    applied: html => ["./manifest.webmanifest", "./icons/icon-192.png", "./cloud.css"].every(href => html.includes(`href="${href}"`)),
    apply(html) {
      const lines = [];
      if (!html.includes('href="./manifest.webmanifest"')) lines.push('<link rel="manifest" href="./manifest.webmanifest" />');
      if (!html.includes('href="./icons/icon-192.png"')) lines.push('<link rel="apple-touch-icon" href="./icons/icon-192.png" />');
      if (!html.includes('href="./cloud.css"')) lines.push('<link rel="stylesheet" href="./cloud.css" />');
      // Last in <head> so the layout patches in cloud.css come after the app's own styles.
      return insertBefore(html, anchor("</head>"), `<!-- TT-CLOUD:head -->\n${lines.join("\n")}`, "  ");
    }
  },
  {
    id: "shell-inert", essential: true, label: "app shell stays inert until the local workspace is ready",
    applied: html => /<div id="appShell"[^>]*\binert\b/.test(html),
    apply: html => replaceOnce(html, /<div id="appShell"([^>]*)>/, (match) => match.replace(/>$/, " inert>"))
  },
  {
    id: "async-main", essential: true, label: "main script is an async function",
    applied: html => /<script>\s*\(async \(\) => \{\s*"use strict";/.test(html),
    apply: html => replaceOnce(html, /<script>\s*\(\(\) => \{\s*"use strict";/, match => match.replace("(() =>", "(async () =>"))
  },
  {
    id: "transition-flag", essential: true, label: "cloudTransition flag",
    applied: html => html.includes("let cloudTransition = false;"),
    apply: html => insertBefore(html, anchor("let store;", "try {", "store = loadStore();"), "let cloudTransition = false; // TT-CLOUD:transition")
  },
  {
    id: "save-feed", essential: true, label: "every device save is forwarded to the cloud queue",
    applied: html => html.includes("window.tennisCloud?.save(serialized)"),
    apply: html => insertAfter(html, anchor('mirrorDeviceSnapshot("store", serialized);'), "window.tennisCloud?.save(serialized); // TT-CLOUD:save")
  },
  {
    id: "save-guard", essential: true, label: "device saves pause while cloud data replaces the workspace",
    applied: html => /function persistEverythingOnDevice\(\) \{\s*if \(cloudTransition\) return;/.test(html),
    apply: html => insertAfter(html, anchor("function persistEverythingOnDevice() {"), "if (cloudTransition) return; // TT-CLOUD:guard", "  ")
  },
  {
    id: "completed-async", essential: true, label: "completed-match saver is asynchronous",
    applied: html => /async function persistCompletedMatchAuthoritatively\(/.test(html),
    apply: html => replaceOnce(html, /function persistCompletedMatchAuthoritatively\(/, "async function persistCompletedMatchAuthoritatively(")
  },
  {
    id: "completed-verify", essential: true, label: "completed matches are read back from device storage",
    applied: html => html.includes("window.tennisCloud.verifyCompleted(match.id)"),
    apply: html => insertBefore(html, anchor('return !!(primarySaved && verifyPrimaryStoreMatchStatus(match.id, "completed")) || guardSaved;'),
      "if (window.tennisCloud) return window.tennisCloud.verifyCompleted(match.id); // TT-CLOUD:verify")
  },
  {
    id: "completed-await", essential: true, label: "every completed-match save is awaited",
    applied: html => unawaitedCompletedSaves(html).length === 0,
    apply: awaitCompletedSaves
  },
  {
    id: "import-route", essential: true, label: "backup import goes through the verified cloud importer",
    applied: html => html.includes("window.tennisCloud.importFile(file)"),
    apply: html => insertAfter(html, anchor("function importBackup(file) {"),
      "if (window.tennisCloud) { // TT-CLOUD:import\n  void window.tennisCloud.importFile(file);\n  return;\n}", "  ")
  },
  {
    id: "connect", essential: true, label: "startup connects the local workspace to cloud sync",
    applied: html => html.includes("TT-CLOUD:connect begin") && html.includes('await import("./cloud.js")') && html.includes("cloud.connect("),
    apply(html) {
      const match = only(html, anchor("applyCompletedMatchGuards();", "const startupSaved = persistStore();"));
      const at = match.index + match[0].lastIndexOf("const startupSaved");
      return html.slice(0, at) + indentBlock(CONNECT, indentAt(html, at)).replace(/^\s+/, "") + "\n" + indentAt(html, at) + html.slice(at);
    }
  },
  {
    id: "shell-ready", essential: true, label: "app shell becomes interactive after a successful start",
    applied: html => /render\(\);\s*\$\("appShell"\)\.inert = false;[^\n]*\n\s*\} catch \(error\) \{\s*console\.error\("Tennis Tracker startup render failed"/.test(html),
    apply(html) {
      const match = only(html, anchor("render();", "} catch (error) {", 'console.error("Tennis Tracker startup render failed", error);'));
      const eol = html.indexOf("\n", match.index);
      return `${html.slice(0, eol + 1)}${indentAt(html, match.index)}$("appShell").inert = false; // TT-CLOUD:ready\n${html.slice(eol + 1)}`;
    }
  },
  {
    id: "recovery", essential: true, label: "startup failure page offers a data export and releases the shell",
    applied: html => html.includes("TT-CLOUD:recovery begin") && html.includes('id="recoveryExport"'),
    apply(html) {
      const match = only(html, /if \(main\) main\.innerHTML = `<div class="screen-stack"><section class="card card-pad"><h2 class="section-title">App recovery<\/h2>[^\n`]*`;\n(\s*)if \(nav\) nav\.className = "bottom-nav hidden";/);
      const indent = match[1];
      return html.slice(0, match.index) + RECOVERY_PAGE.trimStart() + "\n" + indentBlock(RECOVERY_TAIL, indent) + "\n" + indent
        + 'if (nav) nav.className = "bottom-nav hidden";' + html.slice(match.index + match[0].length);
    }
  },
  {
    id: "legacy-worker", essential: false, label: "old service-worker registration removed (the cloud hook registers it)",
    applied: html => !/register\("sw\.js"\)/.test(html),
    apply: html => replaceOnce(html, /[ \t]*if \("serviceWorker" in navigator && location\.protocol !== "file:"\) \{\s*window\.addEventListener\("load", \(\) => navigator\.serviceWorker\.register\("sw\.js"\)\.catch\(\(\) => \{\}\)\);\s*\}\s*\n/, "")
  },
  {
    id: "reset-warning", essential: false, label: "reset warns that linked deletions sync",
    applied: html => html.includes("TT-CLOUD:reset-warning"),
    apply(html) {
      const first = only(html, CLEAR_ORIGINAL);
      const indent = indentAt(html, first.index);
      const withWarning = html.slice(0, first.index - indent.length) + indentBlock(CLEAR_WARNING, indent) + html.slice(first.index + first[0].length);
      return replaceOnce(withWarning, TOAST_ORIGINAL, 'showToast(window.tennisCloud ? "Workspace reset. If linked, pending deletions will sync to the cloud." : "All app data cleared.");');
    }
  },
  {
    id: "media-note-tactical", essential: false, label: "tactical tests note that media stays on the device",
    applied: html => html.includes("Recorded and uploaded media is saved only on this device"),
    apply: html => insertBefore(html, anchor('<div class="tactical-manual-panel"><div class="tactical-tool-head"><strong>Manual Test Input</strong>'), MEDIA_TACTICAL)
  },
  {
    id: "media-note-technical", essential: false, label: "technical analysis notes that media stays on the device",
    applied: html => html.includes("Videos and audio are saved only on this device"),
    apply: html => insertAfter(html, anchor('<div class="technical-sub-media-head">'), MEDIA_TECHNICAL)
  }
];

function statusOf(hook, html) {
  try { return hook.applied(html); } catch { return false; }
}

// Reports which hooks are present without changing anything.
export function inspect(html) {
  const hooks = HOOKS.map(hook => ({
    id: hook.id, label: hook.label, essential: hook.essential, status: statusOf(hook, html) ? "present" : "missing"
  }));
  return summarize(hooks);
}

function summarize(hooks) {
  const missing = hooks.filter(hook => hook.status === "missing" || hook.status === "failed");
  return {
    hooks,
    errors: missing.filter(hook => hook.essential).map(hook =>
      `Cloud hook "${hook.id}" (${hook.label}) is ${hook.status === "failed" ? `missing and could not be restored: ${hook.detail}` : "missing"}.`),
    warnings: missing.filter(hook => !hook.essential).map(hook => `Optional hook "${hook.id}" (${hook.label}) was not applied.`),
    ok: missing.every(hook => !hook.essential)
  };
}

// Returns the file with every hook present, plus a report. Never throws for a bad file: failures
// are reported by hook name so they can be shown to the coach and fixed in ChatGPT.
export function integrate(input) {
  let html = input.replace(/\r\n/g, "\n");
  const hooks = [];
  for (const hook of HOOKS) {
    const entry = { id: hook.id, label: hook.label, essential: hook.essential };
    if (statusOf(hook, html)) {
      hooks.push({ ...entry, status: "present" });
      continue;
    }
    try {
      const next = hook.apply(html);
      if (!statusOf(hook, next)) throw new HookError("it was applied but did not take effect");
      html = next;
      hooks.push({ ...entry, status: "applied" });
    } catch (error) {
      if (!(error instanceof HookError)) throw error;
      hooks.push({ ...entry, status: "failed", detail: error.message });
    }
  }
  return { html, ...summarize(hooks) };
}

// Every inline script must still parse; a syntax slip would otherwise ship a blank app.
export function checkSyntax(html) {
  const problems = [];
  let scripts = 0;
  for (const [, attributes, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/.test(attributes) || /type\s*=\s*["'](?!text\/javascript)/i.test(attributes)) continue;
    scripts += 1;
    try {
      new Function(code);
    } catch (error) {
      problems.push(`Script ${scripts} has a syntax error: ${error.message}`);
    }
  }
  if (!scripts) problems.push("The file contains no inline script, so it is not a Tennis Tracker app file.");
  return problems;
}

const BUILD_META = /<meta name="tt-build" content="([^"]*)"\s*\/?>\n?/;

// The build number the file was published as, or null when it never went through the pipeline.
export function readBuild(html) {
  const value = BUILD_META.exec(html)?.[1];
  return /^\d+$/.test(value ?? "") ? Number(value) : null;
}

// Why a file must not replace the live app, or null when it descends from it. A chat that keeps
// editing its own previous answer is still stamped with the build it started from (the live
// build's parent), so that is accepted too.
export function lineageProblem(stamp, live, { allowUnstamped = false } = {}) {
  if (stamp === null) {
    return allowUnstamped ? null : "This file does not say which version of the app it came from, so there is no way to check that it is not older than the live app. Use \"Get current app file\" and give that file to ChatGPT, or confirm you are sure and publish again.";
  }
  if (stamp !== live.build && stamp !== live.parent) {
    return `This file was made from app build ${stamp}, but the live app is build ${live.build}. Publishing it would undo newer changes. Use "Get current app file", give that file to ChatGPT, and ask it to make your change again.`;
  }
  return null;
}

// Everything the app can check on the phone before uploading; the server repeats it all.
export function preflight(input, builds, { allowUnstamped = false } = {}) {
  const live = builds.at(-1) ?? { build: 0, parent: null };
  const result = integrate(input);
  const stamp = readBuild(input);
  const problems = [...result.errors, ...(result.ok ? checkSyntax(result.html) : [])];
  const lineage = lineageProblem(stamp, live, { allowUnstamped });
  if (lineage) problems.push(lineage);
  return {
    ok: problems.length === 0, problems, warnings: result.warnings, stamp, liveBuild: live.build,
    restored: result.hooks.filter(hook => hook.status === "applied").map(hook => hook.id)
  };
}

export function stampBuild(html, build) {
  const tag = `<meta name="tt-build" content="${build}" />\n`;
  const stripped = html.replace(BUILD_META, "");
  const head = anchor("<head>").exec(stripped);
  if (!head) throw new Error("The file has no <head> to stamp.");
  return stripped.slice(0, head.index + head[0].length) + `\n  ${tag.trimEnd()}` + stripped.slice(head.index + head[0].length);
}
