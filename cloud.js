import { config } from "./config.js";
import {
  FORMAT_VERSION, validateConfig, validateBackup, summarize, toRecords, fromRecords,
  changesBetween, applyChanges, mergeRecords, preserveLocalDrafts, verifyRestored
} from "./cloud-core.js";

let adapter, db, state, configured = false, working = false, replacing = false;
let writes = Promise.resolve(), syncTimer, status = "Starting local storage...";
let storageError = null, review = null, cloudPreview = null, importPreview = null;
let signature = "", panel, badge, notice, ready = false;
// "info" statuses stay out of sight (they live in Settings > Data); only "warn"/"error" raise the notice.
let statusTone = "info", dismissedStatus = "";
// A downloaded app update waiting to be installed; installing is always the coach's tap.
let updateWorker = null, updateDismissed = false;
let checkForUpdate = async () => {};
const UPDATE_TEXT = "New app version ready: tap to install";
const SNAPSHOT_PREFIX = "snapshot:";
const SNAPSHOTS_KEPT = 3;
const clone = value => structuredClone(value);
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tennis-tracker-cloud-v1", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("state");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Local storage upgrade is blocked. Close other app tabs and reload."));
  });
}

function transaction(mode, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("state", mode);
    const store = tx.objectStore("state");
    const request = mode === "readonly" ? store.get("workspace") : store.put(value, "workspace");
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error || new Error("Local database transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Local database transaction aborted."));
  });
}

function keyedRequest(mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("state", mode);
    const request = action(tx.objectStore("state"));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error || new Error("Local database transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Local database transaction aborted."));
  });
}

const snapshotKeys = async () =>
  (await keyedRequest("readonly", store => store.getAllKeys())).filter(key => String(key).startsWith(SNAPSHOT_PREFIX)).sort();

// Taken before a new app build first touches the workspace: the cloud keeps no history, so
// these device copies are the way back from a bad update.
async function takeSnapshot(workspace, toBuild) {
  const key = `${SNAPSHOT_PREFIX}${new Date().toISOString()}`;
  await keyedRequest("readwrite", store => store.put({
    takenAt: new Date().toISOString(), fromBuild: workspace.build ?? null, toBuild, store: workspace.store
  }, key));
  for (const old of (await snapshotKeys()).slice(0, -SNAPSHOTS_KEPT)) {
    await keyedRequest("readwrite", store => store.delete(old));
  }
}

const currentBuild = () => document.querySelector('meta[name="tt-build"]')?.content ?? null;

// Errors come first (they risk data), then an update, then routine reminders.
function noticeContent() {
  const problem = statusTone !== "info" && status !== dismissedStatus ? { text: status, tone: statusTone, kind: "status" } : null;
  const update = updateWorker && !updateDismissed ? { text: UPDATE_TEXT, tone: "warn", kind: "update" } : null;
  return problem?.tone === "error" ? problem : update || problem;
}

function renderNotice() {
  const content = noticeContent();
  notice.hidden = !content;
  if (!content) return;
  badge.textContent = content.text;
  badge.dataset.error = String(content.tone === "error");
  notice.dataset.tone = content.tone;
  notice.dataset.kind = content.kind;
}

function setStatus(message, tone = "info") {
  status = message;
  statusTone = tone === true ? "error" : tone || "info";
  renderNotice();
  const text = panel.querySelector("#cloud-status");
  if (text) text.textContent = message;
  const entry = document.querySelector("#cloud-entry-status");
  if (entry) entry.textContent = message;
}

function fail(error) {
  if (error.transient) {
    // A weak signal at the court is routine: keep scoring quietly and retry later.
    console.warn("Tennis Tracker cloud unreachable:", error.cause || error);
    setStatus(error.message);
    return;
  }
  console.error("Tennis Tracker cloud/local storage:", error);
  setStatus(error.message || String(error), "error");
}

function persist() {
  const snapshot = clone(state);
  const next = writes.then(() => transaction("readwrite", snapshot)).catch(error => {
    // Callers report the rejection too; it must carry this wording, not the raw storage error.
    const failure = new Error(`Device save failed: ${error.message}. Export a backup now; do not close this page.`);
    failure.cause = error;
    storageError = failure;
    fail(failure);
    throw failure;
  });
  // Keep the queue usable for an explicit retry.
  writes = next.catch(() => {});
  return next.then(() => { storageError = null; });
}

function pending() {
  return state.linked ? changesBetween(state.base, toRecords(state.store)).length : 0;
}

function settledStatus() {
  if (storageError) return;
  const count = pending();
  if (!state.linked) setStatus(configured ? "Not backed up to the cloud yet: tap to sign in" : "Saved on this device only", configured ? "warn" : "info");
  else if (!configured) setStatus("Saved locally; cloud configuration required", "error");
  else if (!state.session) setStatus("Cloud sign-in needed: tap to resume backup", "warn");
  else if (!navigator.onLine) setStatus(count ? `Offline: ${count} pending records` : "Offline: saved on this device");
  else setStatus(count ? `Saved locally: ${count} pending records` : `Synced${state.lastSynced ? ` at ${new Date(state.lastSynced).toLocaleTimeString()}` : ""}`);
}

function scheduleSync(delay = 5000) {
  if (!configured || !state?.linked || !state.session || syncTimer) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (actionRunning) { scheduleSync(2000); return; }
    void sync().catch(fail);
  }, delay);
}

export function save(serialized) {
  if (!ready || replacing) return;
  const nextSignature = serialized.replace(/"lastSavedAt":"[^"]*"/, '"lastSavedAt":""');
  if (signature === nextSignature) return;
  signature = nextSignature;
  state.store = JSON.parse(serialized);
  setStatus("Saving on this device...");
  void persist().then(() => {
    if (!review) settledStatus();
    if (pending()) scheduleSync();
  }).catch(fail);
}

export function isReplacing() { return replacing; }

async function flush() {
  adapter.flush();
  await persist();
  await writes;
  if (storageError) throw storageError;
}

async function verifyCompleted(matchId) {
  try {
    await flush();
    const stored = await transaction("readonly");
    if (stored.store.matches.find(match => match.id === matchId)?.status !== "completed") {
      throw new Error("The completed match could not be verified in device storage.");
    }
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
}

async function reachable(promise) {
  try { return await promise; } catch (cause) {
    const error = new Error("Cloud unreachable: saved on this device, will sync when the connection returns.");
    error.transient = true;
    error.cause = cause;
    throw error;
  }
}

async function request(path, body, token, method = "POST") {
  if (!configured) throw new Error("Cloud is disabled. Check the Supabase project URL and public key in config.js.");
  const response = await reachable(fetch(`${config.supabaseUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: {
      apikey: config.supabaseKey,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
    cache: "no-store"
  }));
  const text = await reachable(response.text());
  let result;
  try { result = text ? JSON.parse(text) : {}; } catch {
    throw new Error(`Backend returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const message = result.msg || result.message || result.error_description || result.error || `HTTP ${response.status}`;
    if (response.status === 401) throw new Error(`Sign-in expired or invalid: ${message}. Reconnect in Cloud & backup.`);
    throw new Error(`Backend request failed: ${message}`);
  }
  if (result.error) throw new Error(String(result.error));
  return result;
}

async function token() {
  if (!state.session) throw new Error("Sign in to connect to the cloud.");
  if (state.session.expires_at * 1000 > Date.now() + 60000) return state.session.access_token;
  const session = await request("/auth/v1/token?grant_type=refresh_token", { refresh_token: state.session.refresh_token });
  if (session.user?.id !== state.ownerId) throw new Error("Refreshed session does not match this workspace.");
  state.session = session;
  await persist();
  return session.access_token;
}

async function rpc(name, body) {
  return request(`/rest/v1/rpc/${name}`, body, await token());
}

function validatePull(result) {
  if (!Number.isSafeInteger(result.revision) || result.revision < 0 || !Array.isArray(result.records)) {
    throw new Error("Invalid cloud response. Check that the supplied Supabase schema is installed.");
  }
  return result;
}

async function pull(since) {
  return validatePull(await rpc("tracker_pull", { p_since: since }));
}

function applyStore(store) {
  replacing = true;
  try {
    state.store = adapter.prepare(clone(store));
    signature = "";
    adapter.replace(clone(state.store));
  } finally { replacing = false; }
}

export async function sync() {
  if (!configured || working || !state.linked || !state.session) return;
  if (!navigator.onLine) { settledStatus(); return; }
  working = true;
  try {
    await flush();
    setStatus("Syncing...");
    const pulled = await pull(state.revision);
    const remote = applyChanges(state.base, pulled.records);
    // Read the latest local state after the network round trip, not the state we sent.
    adapter.flush();
    const local = toRecords(state.store);
    const result = mergeRecords(state.base, local, remote);
    if (result.conflicts.length) {
      review = { conflicts: result.conflicts };
      setStatus(`${result.conflicts.length} sync conflicts: open Cloud & backup`, true);
      renderPanel();
      return;
    }
    if (changesBetween(local, result.merged).length) {
      if (!adapter.canReplace()) {
        review = { deferred: true };
        setStatus("Cloud updates waiting: finish editing and return Home");
        return;
      }
      const mergedStore = preserveLocalDrafts(fromRecords(result.merged), state.store);
      applyStore(mergedStore);
    }
    state.base = remote;
    state.revision = pulled.revision;
    review = null;
    await persist();
    const changes = changesBetween(state.base, toRecords(state.store));
    if (changes.length > 5000) throw new Error("More than 5,000 changed records. Export a backup and contact the app administrator.");
    if (changes.length) {
      const pushed = await rpc("tracker_push", { p_revision: state.revision, p_changes: changes });
      if (pushed.conflict) {
        setStatus("Cloud changed during sync; retrying safely...");
        scheduleSync(2000);
        return;
      }
      if (pushed.revision !== state.revision + 1) throw new Error("Unexpected cloud revision; sync was not confirmed.");
      state.base = applyChanges(remote, changes);
      state.revision = pushed.revision;
    }
    state.lastSynced = new Date().toISOString();
    await persist();
    settledStatus();
    if (pending()) scheduleSync();
    renderPanel();
  } finally { working = false; }
}

function downloadBackup(store = state.store) {
  const blob = new Blob([JSON.stringify(store, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tennis-tracker-recovery-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function summaryHtml(store) {
  const summary = summarize(store);
  return `<ul>${Object.entries(summary.collections).map(([name, count]) => `<li>${escape(name)}: ${count}</li>`).join("")}</ul>
    <p>${summary.points} logged points.</p>
    ${summary.localFiles ? `<p><strong>${summary.localFiles} file references:</strong> actual files are not inside this JSON backup and will not transfer.</p>` : ""}`;
}

export async function importFile(file) {
  if (working) throw new Error("Wait for the current cloud operation to finish.");
  if (state.linked && Object.keys(state.base).length) {
    throw new Error("This workspace is already linked to cloud data. Import is disabled to prevent overwrites. Use Download cloud on a new device, or import before first linking.");
  }
  if (file.size > 50 * 1024 * 1024) throw new Error("Backup exceeds the 50 MiB import limit.");
  let parsed;
  try { parsed = JSON.parse(await file.text()); } catch {
    throw new Error("This file is not valid JSON. The existing workspace was not changed.");
  }
  validateBackup(parsed, adapter.version);
  const prepared = adapter.prepare(clone(parsed));
  const before = summarize(parsed), after = summarize(prepared);
  for (const [collection, count] of Object.entries(before.collections)) {
    if (count !== after.collections[collection]) {
      throw new Error(`Version conversion changed the ${collection} count. Import stopped; the current data was not changed.`);
    }
  }
  if (before.points !== after.points) throw new Error("Version conversion changed the point count. Import stopped.");
  importPreview = prepared;
  renderPanel();
  if (!panel.open) panel.showModal();
}

async function restoreImport() {
  if (!importPreview) return;
  if (!adapter.canReplace()) throw new Error("Finish editing and return Home before restoring a backup.");
  if (!confirm("Replace this device's current workspace with this backup? A recovery JSON of the current data will download first. Actual media files are not transferred.")) return;
  await flush();
  downloadBackup();
  const previous = clone(state.store);
  const candidate = clone(importPreview);
  working = true;
  adapter.freeze(true);
  try {
    applyStore(candidate);
    await persist();
    const stored = await transaction("readonly");
    verifyRestored(candidate, stored.store);
    importPreview = null;
    review = null;
    settledStatus();
    renderPanel();
    panel.querySelector("#cloud-message").textContent = "Local restore verified against the backup. Sign in, then choose Upload this device to migrate it.";
  } catch (error) {
    applyStore(previous);
    await persist();
    throw error;
  } finally {
    working = false;
    adapter.freeze(false);
  }
}

async function signIn(form) {
  if (!configured) throw new Error("Configure the Supabase project URL and public key in config.js first.");
  const email = form.querySelector('[name="email"]').value.trim();
  const passwordInput = form.querySelector('[name="password"]');
  const password = passwordInput.value;
  passwordInput.value = "";
  const session = await request("/auth/v1/token?grant_type=password", { email, password });
  if (!session.user?.id || !session.access_token || !session.refresh_token) throw new Error("Incomplete sign-in response.");
  if (state.ownerId && state.ownerId !== session.user.id) {
    throw new Error("This device is bound to another account. Export its data and use a separate browser profile for the other account.");
  }
  const previous = { ownerId: state.ownerId, session: state.session, project: state.project };
  state.ownerId = session.user.id;
  state.session = session;
  state.project = config.supabaseUrl.replace(/\/$/, "");
  // Also checks administrator approval before offering either direction of migration.
  let result;
  try {
    result = await pull(0);
  } catch (error) {
    Object.assign(state, previous);
    await persist();
    renderPanel();
    throw error;
  }
  await persist();
  cloudPreview = { ...result, all: applyChanges({}, result.records) };
  if (state.linked) await sync();
  else setStatus("Signed in: choose upload or download to finish cloud setup", "warn");
  renderPanel();
}

async function refreshPreview() {
  const result = await pull(0);
  cloudPreview = { ...result, all: applyChanges({}, result.records) };
  renderPanel();
}

async function linkUpload() {
  const result = await pull(0);
  if (result.records.length || result.revision !== 0) {
    throw new Error("This account already has cloud history. Download its data instead; uploading has been blocked.");
  }
  await flush();
  state.base = {};
  state.revision = 0;
  state.linked = true;
  await persist();
  await sync();
  if (!pending()) await verifyCloud();
  renderPanel();
}

async function linkDownload() {
  if (!adapter.canReplace()) throw new Error("Finish editing and return Home before downloading cloud data.");
  const result = await pull(0);
  const records = applyChanges({}, result.records);
  const downloaded = fromRecords(records);
  if (!confirm("Replace this device's workspace with the cloud copy? A recovery JSON of this device will download first. Device-local files will not transfer.")) return;
  await flush();
  downloadBackup();
  working = true;
  adapter.freeze(true);
  try {
    applyStore(downloaded);
    state.base = records;
    state.revision = result.revision;
    state.linked = true;
    state.lastSynced = new Date().toISOString();
    await persist();
    verifyRestored(downloaded, (await transaction("readonly")).store);
    settledStatus();
    renderPanel();
    panel.querySelector("#cloud-message").textContent = "Cloud download and local restore verified. Check historical scores and notes before retiring the old phone.";
  } finally { working = false; adapter.freeze(false); }
}

async function verifyCloud() {
  await flush();
  if (pending()) throw new Error("Sync all pending changes before verifying the cloud copy.");
  const result = await pull(0);
  if (result.revision !== state.revision) throw new Error("Cloud changed on another device. Sync first, then verify again.");
  const remoteStore = fromRecords(applyChanges({}, result.records));
  verifyRestored(state.store, remoteStore);
  const summary = summarize(remoteStore);
  setStatus(`Cloud verified: ${summary.collections.players} players, ${summary.collections.matches} matches, ${summary.points} points`);
}

async function resolveConflicts(choice) {
  if (!adapter.canReplace()) throw new Error("Finish editing and return Home before resolving conflicts.");
  if (!confirm(`Keep the ${choice === "local" ? "device" : "cloud"} version of ALL conflicting records? Non-conflicting edits are kept from both. A recovery JSON will download first.`)) return;
  await flush();
  downloadBackup();
  const result = await pull(state.revision);
  adapter.flush();
  const remote = applyChanges(state.base, result.records);
  const merged = mergeRecords(state.base, toRecords(state.store), remote, choice);
  applyStore(preserveLocalDrafts(fromRecords(merged.merged), state.store));
  state.base = remote;
  state.revision = result.revision;
  review = null;
  await persist();
  await sync();
}

function renderPanel() {
  if (!state) return;
  const signedIn = !!state.session;
  panel.innerHTML = `
    <header><h2>Cloud &amp; backup</h2><button type="button" id="cloud-close" aria-label="Close cloud settings">Close</button></header>
    <p id="cloud-status" role="status">${escape(status)}</p>
    <p id="cloud-message" role="status"></p>
    <p class="cloud-note"><strong>Only stats, text, and file descriptions sync.</strong> Videos, photos, audio, and uploaded files are saved only on this device, not backed up or transferred. Browser data can be cleared: keep separate JSON backups.</p>
    <section><h3>Device backup</h3>
      <button id="cloud-export" type="button">Export complete JSON backup</button>
      <label class="cloud-file">Preview backup to import<input id="cloud-import" type="file" accept=".json,application/json"></label>
      ${importPreview ? `<div class="cloud-preview"><h4>Backup preview</h4>${summaryHtml(importPreview)}<button id="cloud-restore" type="button">Restore and verify on this device</button><button id="cloud-cancel-import" type="button">Cancel import</button></div>` : ""}
    </section>
    <section><h3>Supabase account</h3>
      ${!configured ? `<p>Add your project URL and <strong>public publishable/anon key</strong> to config.js to enable sign-in. Never use a secret/service-role key. Local backup and scoring work without cloud configuration.</p>` : ""}
      ${signedIn ? `<p>Signed in: ${escape(state.session.user.email || state.ownerId)}</p>
        <button id="cloud-disconnect" type="button">Disconnect cloud (keep device data)</button>
        ${state.linked ? `<button id="cloud-sync" type="button">Sync now</button><button id="cloud-verify" type="button">Verify cloud copy</button>` : `<button id="cloud-preview" type="button">Check cloud data</button>`}
        ${!state.linked && cloudPreview ? (Object.keys(cloudPreview.all).length
          ? `<div class="cloud-preview"><h4>Cloud data</h4>${summaryHtml(fromRecords(cloudPreview.all))}<button id="cloud-download" type="button">Download cloud to this device</button></div>`
          : `<p>This account's cloud workspace is empty. Restore your backup above first.</p><button id="cloud-upload" type="button">Upload this device and verify cloud copy</button>`) : ""}
      ` : `<form id="cloud-login"><label>Email<input name="email" type="email" autocomplete="username" required ${configured ? "" : "disabled"}></label><label>Password<input name="password" type="password" autocomplete="current-password" required ${configured ? "" : "disabled"}></label><button type="submit" ${configured ? "" : "disabled"}>Sign in</button></form>
        <p>Accounts are created and approved by the app administrator. There is no public sign-up.</p>`}
    </section>
    ${review?.conflicts ? `<section class="cloud-conflicts"><h3>Conflicting records</h3><p>Neither version has been overwritten. Export a recovery backup before choosing.</p><ul>${review.conflicts.map(record => `<li>${escape(record.collection)} / ${escape(record.id)}</li>`).join("")}</ul><button id="cloud-keep-local" type="button">Keep device versions of conflicts</button><button id="cloud-keep-cloud" type="button">Keep cloud versions of conflicts</button></section>` : ""}
    ${review?.deferred ? `<p>Cloud updates are waiting. Close this panel, finish editing, return Home, then choose Sync now.</p>` : ""}
    ${signedIn && configured ? `<section id="cloud-updates"></section>` : ""}
    <section><h3>Installation &amp; offline use</h3><p id="cloud-offline-status">Checking offline app availability...</p><p class="cloud-note">App build ${escape(currentBuild() ?? "unstamped")}</p><button id="cloud-storage" type="button">Request persistent device storage</button><button id="cloud-update" type="button" hidden>Install downloaded app update</button></section>
    <section><h3>Safety copies</h3><p class="cloud-note">Before each app update this device saves a copy of its data and keeps the last ${SNAPSHOTS_KEPT}. The cloud keeps no history, so these are the way back from a bad update.</p><div id="cloud-snapshots">Checking...</div></section>
    <p class="cloud-note">V1 is private to the signed-in coach. The app's Student/Parent preview is not a cloud access permission or a separate player account.</p>`;
  const on = (id, callback) => panel.querySelector(`#${id}`)?.addEventListener("click", () => void runAction(callback));
  on("cloud-close", () => panel.close());
  on("cloud-export", () => {
    adapter.flush();
    downloadBackup(adapter.getStore());
  });
  on("cloud-restore", restoreImport);
  on("cloud-cancel-import", () => { importPreview = null; renderPanel(); });
  on("cloud-disconnect", async () => {
    await flush();
    state.session = null;
    updatesHost = null;
    cloudPreview = null;
    review = null;
    await persist();
    settledStatus();
    renderPanel();
  });
  on("cloud-sync", sync);
  on("cloud-verify", verifyCloud);
  on("cloud-preview", refreshPreview);
  on("cloud-upload", linkUpload);
  on("cloud-download", linkDownload);
  on("cloud-keep-local", () => resolveConflicts("local"));
  on("cloud-keep-cloud", () => resolveConflicts("cloud"));
  on("cloud-storage", async () => {
    if (!navigator.storage?.persist) throw new Error("Persistent storage requests are not supported by this browser.");
    const granted = await navigator.storage.persist();
    panel.querySelector("#cloud-message").textContent = granted
      ? "Persistent storage granted. Separate backups are still necessary."
      : "Persistent storage was not granted. Install the app and keep separate backups.";
  });
  panel.querySelector("#cloud-import").addEventListener("change", event => {
    const file = event.target.files[0];
    if (file) void runAction(() => importFile(file));
  });
  panel.querySelector("#cloud-login")?.addEventListener("submit", event => {
    event.preventDefault();
    void runAction(() => signIn(event.target));
  });
  if (importPreview) panel.querySelector("#cloud-restore").scrollIntoView({ block: "nearest" });
  void updateOfflineStatus().catch(fail);
  void renderSnapshots().catch(fail);
  void mountUpdatesSection().catch(fail);
}

// Kept across panel re-renders so a publish in progress is never wiped by a background refresh.
let updatesHost = null;
async function mountUpdatesSection() {
  const slot = panel.querySelector("#cloud-updates");
  if (!slot) return;
  if (updatesHost) { slot.replaceWith(updatesHost); return; }
  updatesHost = document.createElement("section");
  updatesHost.id = "cloud-updates";
  slot.replaceWith(updatesHost);
  const { mountUpdates } = await import("./update-ui.js");
  mountUpdates(updatesHost, {
    url: config.supabaseUrl.replace(/\/$/, ""), key: config.supabaseKey, userId: state.ownerId,
    token, currentBuild, checkForUpdate: () => checkForUpdate()
  });
}

async function renderSnapshots() {
  const holder = panel.querySelector("#cloud-snapshots");
  if (!holder) return;
  const keys = (await snapshotKeys()).reverse();
  holder.textContent = keys.length ? "" : "None yet.";
  for (const key of keys) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `Download copy from ${new Date(key.slice(SNAPSHOT_PREFIX.length)).toLocaleString()}`;
    button.onclick = () => void runAction(async () => {
      downloadBackup((await keyedRequest("readonly", store => store.get(key))).store);
    });
    holder.append(button);
  }
}

let actionRunning = false;
async function runAction(action) {
  if (actionRunning) return;
  actionRunning = true;
  try { await action(); } catch (error) {
    fail(error);
    const message = panel.querySelector("#cloud-message");
    if (message) message.textContent = error.message;
  } finally { actionRunning = false; }
}

async function installUpdate() {
  const waiting = updateWorker || (await navigator.serviceWorker?.getRegistration())?.waiting;
  if (!waiting) return;
  await flush();
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  waiting.postMessage({ type: "ACTIVATE_UPDATE" });
}

async function updateOfflineStatus() {
  const registration = await navigator.serviceWorker?.getRegistration();
  const message = panel.querySelector("#cloud-offline-status");
  if (!message) return;
  message.textContent = registration?.active
    ? "Offline app shell is installed. Open it once online on every new device before relying on offline scoring."
    : "Offline app shell is not installed yet. Stay online until installation completes.";
  const button = panel.querySelector("#cloud-update");
  if (registration?.waiting && button) {
    button.hidden = false;
    button.onclick = () => void runAction(installUpdate);
  }
}

// The browser re-checks sw.js on its own, but only at navigations; also check when the coach
// returns to the app, so a published change reaches the phone without reinstalling anything.
function watchForUpdates() {
  if (!navigator.serviceWorker) return;
  let lastCheck = 0;
  const track = registration => {
    const waiting = () => {
      if (registration.waiting && navigator.serviceWorker.controller) {
        updateWorker = registration.waiting;
        renderNotice();
      }
    };
    waiting();
    registration.addEventListener("updatefound", () => registration.installing?.addEventListener("statechange", waiting));
    return registration;
  };
  const check = async () => {
    lastCheck = Date.now();
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration) await track(registration).update().catch(() => {});
  };
  checkForUpdate = check;
  void navigator.serviceWorker.ready.then(track).then(check).catch(() => {});
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastCheck > 5 * 60000) void check();
  });
}

async function claimWriter() {
  if (!navigator.locks) throw new Error("This browser cannot safely lock the offline workspace. Use current Chrome on Android, Edge, or Safari over HTTPS.");
  return new Promise((resolve, reject) => {
    navigator.locks.request("tennis-tracker-workspace-writer", { ifAvailable: true }, lock => {
      if (!lock) {
        reject(new Error("This app is already open in another tab. Close that tab, then reload to avoid conflicting device saves."));
        return;
      }
      resolve();
      return new Promise(() => {});
    }).catch(reject);
  });
}

function openPanel() {
  renderPanel();
  panel.showModal();
}

// The Settings screen is app-owned and re-rendered often, so the entry row is re-inserted
// whenever its "Data" section appears. That also keeps it working in regenerated app files.
function mountSettingsEntry() {
  const main = document.getElementById("appMain");
  if (!main) return;
  const insert = () => {
    const anchor = main.querySelector('[data-action="export-all"]');
    if (!anchor || main.querySelector("#cloud-entry")) return;
    const entry = document.createElement("div");
    entry.id = "cloud-entry";
    entry.innerHTML = `<button class="btn btn-secondary full-width" type="button">Cloud &amp; backup</button>
      <div id="cloud-entry-status" class="settings-report-description" role="status"></div>`;
    entry.querySelector("#cloud-entry-status").textContent = status;
    entry.querySelector("button").addEventListener("click", openPanel);
    anchor.before(entry);
  };
  new MutationObserver(insert).observe(main, { childList: true, subtree: true });
  insert();
}

export async function connect(app) {
  adapter = app;
  notice = document.createElement("div");
  notice.id = "cloud-notice";
  notice.hidden = true;
  badge = document.createElement("button");
  badge.id = "cloud-badge";
  badge.type = "button";
  badge.setAttribute("aria-label", "Open Cloud and backup");
  badge.setAttribute("aria-live", "polite");
  const dismiss = document.createElement("button");
  dismiss.id = "cloud-dismiss";
  dismiss.type = "button";
  dismiss.textContent = "\u00d7";
  dismiss.setAttribute("aria-label", "Hide this notice");
  // A new or different problem raises the notice again; the same one stays dismissed.
  dismiss.onclick = () => {
    if (notice.dataset.kind === "update") updateDismissed = true;
    else dismissedStatus = status;
    renderNotice();
  };
  notice.append(badge, dismiss);
  document.body.append(notice);
  panel = document.createElement("dialog");
  panel.id = "cloud-panel";
  document.body.append(panel);
  badge.onclick = () => (notice.dataset.kind === "update" ? void runAction(installUpdate) : openPanel());
  setStatus(status);
  mountSettingsEntry();
  try {
    await start();
  } catch (error) {
    fail(error);
    throw error;
  }
}

async function start() {
  await claimWriter();
  db = await openDb();
  db.onversionchange = () => {
    db.close();
    adapter.freeze(true);
    fail(new Error("Device storage changed in another app version. Reload this page before continuing."));
  };
  const existing = await transaction("readonly");
  if (existing && existing.format !== FORMAT_VERSION) throw new Error("Unsupported device workspace version. Export a backup before updating.");
  const build = currentBuild();
  if (existing && existing.build !== build) {
    try { await takeSnapshot(existing, build); } catch (error) {
      fail(new Error(`Could not save a safety copy before the app update: ${error.message}`));
    }
  }
  state = existing || {
    format: FORMAT_VERSION, store: clone(adapter.getStore()), base: {}, revision: 0,
    ownerId: null, project: null, linked: false, session: null, lastSynced: null
  };
  state.build = build;
  validateBackup(state.store, adapter.version);
  let configurationError;
  try { configured = validateConfig(config); } catch (error) { configurationError = error; }
  if (state.project && state.project !== config.supabaseUrl.replace(/\/$/, "")) {
    configured = false;
    configurationError = new Error("This device's data belongs to another Supabase project. Restore the original config or use a separate browser profile. Cloud sync is disabled.");
  }
  applyStore(state.store);
  await persist();
  ready = true;
  watchForUpdates();
  window.tennisCloud = { save, importFile: file => runAction(() => importFile(file)), isReplacing, verifyCompleted };
  settledStatus();
  if (configurationError) fail(configurationError);
  renderPanel();
  window.addEventListener("online", () => { settledStatus(); scheduleSync(500); });
  window.addEventListener("offline", settledStatus);
  window.addEventListener("pagehide", () => {
    void persist().catch(fail);
  });
  setInterval(() => {
    if (document.visibilityState === "visible") scheduleSync(1);
  }, 60000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleSync(500);
  });
  if (configured) scheduleSync(1000);
}
