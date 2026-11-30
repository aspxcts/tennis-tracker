// The "App updates" section of the Cloud & backup panel: guides the coach from "ask ChatGPT for a
// change" to "it is on every phone", and back again if a change turns out to be wrong.
import { preflight } from "./integrate.js";
import { INSTRUCTIONS, fixRequest } from "./chatgpt-contract.js";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const gzip = file => new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();

const MESSAGES = {
  queued: "Waiting for the publisher to start...",
  running: "Checking the app and publishing. This takes about 3 to 5 minutes; you can keep using the app.",
  published: "Published. This phone will offer \"New app version ready\" in a minute or two."
};

export async function loadBuilds(currentBuild) {
  try {
    const response = await fetch("./builds.json", { cache: "no-store" });
    if (response.ok) return await response.json();
  } catch { /* offline: the server repeats every check anyway */ }
  return [{ build: Number(currentBuild) || 0, parent: null }];
}

function copy(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const box = document.createElement("textarea");
  box.value = text;
  document.body.append(box);
  box.select();
  document.execCommand("copy");
  box.remove();
  return Promise.resolve();
}

export function mountUpdates(container, api) {
  container.innerHTML = `
    <h3>App updates</h3>
    <p class="cloud-note">Change the app with ChatGPT, then publish it here so it reaches every phone. Nothing goes live unless it passes the automatic checks, and you can always go back.</p>
    <ol class="cloud-steps">
      <li><button type="button" data-upd="get">Get current app file</button> <button type="button" data-upd="instructions">Copy instructions for ChatGPT</button>
        <div class="cloud-note">In ChatGPT, attach the file, paste the instructions, then describe your change.</div></li>
      <li><label class="cloud-file">Choose the updated file from ChatGPT<input type="file" data-upd="file" accept=".html,text/html"></label></li>
    </ol>
    <div data-upd="report" role="status"></div>
    <label data-upd="sure" hidden><input type="checkbox" data-upd="sure-box"> I am sure this file was made from the latest version of the app</label>
    <label>What did you change? (optional)<input data-upd="note" maxlength="200" placeholder="e.g. Bigger Ace button"></label>
    <button type="button" data-upd="publish" disabled>Publish update</button>
    <div data-upd="progress" role="status"></div>
    <h4>Previous versions</h4>
    <div data-upd="history">Loading...</div>`;
  const $ = name => container.querySelector(`[data-upd="${name}"]`);
  let chosen = null;
  let busy = false;

  const show = (element, text, tone) => {
    element.textContent = text;
    element.dataset.tone = tone || "";
  };

  async function chosenReport() {
    if (!chosen) return;
    const builds = await loadBuilds(api.currentBuild());
    const report = preflight(chosen, builds, { allowUnstamped: $("sure-box").checked });
    const box = $("report");
    box.textContent = "";
    $("sure").hidden = report.stamp !== null;
    if (report.ok) {
      show(box, `Ready to publish as build ${report.liveBuild + 1}.${report.restored.length ? ` ${report.restored.length} cloud hook(s) were removed by ChatGPT and will be restored automatically.` : ""}`, "ok");
    } else {
      const list = document.createElement("ul");
      for (const problem of report.problems) list.append(Object.assign(document.createElement("li"), { textContent: problem }));
      const help = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy a message for ChatGPT" });
      help.onclick = () => void copy(fixRequest(report.problems));
      box.dataset.tone = "bad";
      box.append(Object.assign(document.createElement("strong"), { textContent: "This file cannot be published yet:" }), list, help);
    }
    $("publish").disabled = !report.ok || busy;
  }

  $("get").onclick = async () => {
    const response = await fetch("./TennisTracker582-4.html");
    const url = URL.createObjectURL(await response.blob());
    const link = Object.assign(document.createElement("a"), { href: url, download: `TennisTracker-build-${api.currentBuild() ?? "current"}.html` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  $("instructions").onclick = async () => {
    await copy(INSTRUCTIONS);
    show($("progress"), "Instructions copied. Paste them into ChatGPT with your file.", "ok");
  };
  $("file").onchange = async event => {
    const file = event.target.files[0];
    chosen = file ? await file.text() : null;
    $("sure-box").checked = false;
    await chosenReport();
  };
  $("sure-box").onchange = chosenReport;

  async function call(path, body) {
    const response = await fetch(`${api.url}/functions/v1/request-publish${path}`, {
      method: "POST",
      headers: { apikey: api.key, Authorization: `Bearer ${await api.token()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `The publishing service answered HTTP ${response.status}.`);
    return result;
  }

  // Pages can take a minute to serve the new build; keep looking for it without blocking the form.
  async function arrival() {
    for (let check = 0; check < 16 && container.isConnected; check += 1) {
      await api.checkForUpdate();
      await wait(15000);
    }
  }

  async function follow(requestId) {
    const box = $("progress");
    for (let attempt = 0; attempt < 90 && container.isConnected; attempt += 1) {
      const result = await call("/status", { requestId }).catch(error => ({ state: "unreachable", message: error.message }));
      if (result.state === "published") {
        show(box, MESSAGES.published, "ok");
        void arrival();
        return;
      }
      if (result.state === "failed") {
        box.textContent = "";
        box.dataset.tone = "bad";
        const help = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy a message for ChatGPT" });
        help.onclick = () => void copy(fixRequest([result.message]));
        box.append(Object.assign(document.createElement("strong"), { textContent: "Not published: " }), document.createTextNode(result.message), document.createElement("br"), help);
        return;
      }
      show(box, MESSAGES[result.state] || "Checking progress...", "");
      await wait(5000);
    }
    show(box, "Still working. Check again from this panel in a few minutes.", "");
  }

  async function run(body, upload) {
    if (busy) return;
    busy = true;
    $("publish").disabled = true;
    try {
      show($("progress"), "Sending...", "");
      const requestId = crypto.randomUUID();
      if (upload) {
        const path = `${api.userId}/${requestId}.html.gz`;
        const sent = await fetch(`${api.url}/storage/v1/object/app-inbox/${path}`, {
          method: "POST",
          headers: { apikey: api.key, Authorization: `Bearer ${await api.token()}`, "Content-Type": "application/gzip", "x-upsert": "false" },
          body: await gzip(upload)
        });
        if (!sent.ok) throw new Error(`The file could not be uploaded (HTTP ${sent.status}).`);
        body = { ...body, path };
      }
      await call("", { ...body, requestId });
      await follow(requestId);
    } catch (error) {
      show($("progress"), error.message, "bad");
    } finally {
      busy = false;
      await chosenReport();
    }
  }

  $("publish").onclick = () => run({ allowUnstamped: $("sure-box").checked, note: $("note").value.trim() }, new Blob([chosen], { type: "text/html" }));

  void loadBuilds(api.currentBuild()).then(builds => {
    const holder = $("history");
    holder.textContent = builds.length > 1 ? "" : "No earlier versions yet.";
    for (const entry of builds.slice(-6, -1).reverse()) {
      const row = document.createElement("div");
      row.innerHTML = `Build ${escape(entry.build)} · ${escape(new Date(entry.publishedAt || 0).toLocaleDateString())}${entry.note ? ` · ${escape(entry.note)}` : ""} `;
      const restore = Object.assign(document.createElement("button"), { type: "button", textContent: "Restore this version" });
      restore.onclick = () => {
        if (confirm(`Restore build ${entry.build}? It is published again as a new build, and your phones will offer it as an update.`)) void run({ restoreBuild: entry.build, note: `Restore of build ${entry.build}` });
      };
      row.append(restore);
      holder.append(row);
    }
  });
}
