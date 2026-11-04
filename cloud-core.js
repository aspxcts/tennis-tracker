export const FORMAT_VERSION = 1;
const reserved = new Set(["__meta", "__order", "__proto__", "constructor", "prototype"]);

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function recordKey(collection, id) {
  return JSON.stringify([collection, id]);
}

function assertTextOnly(value) {
  if (typeof value === "string" && /^(?:data:|blob:)/i.test(value)) {
    throw new Error("Embedded files cannot be uploaded. Keep media in the device-local library.");
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (reserved.has(key)) throw new Error(`Unsupported field name: ${key}`);
      assertTextOnly(child);
    }
  }
}

export function validateBackup(store, maxVersion = 143) {
  if (!store || typeof store !== "object" || Array.isArray(store)
    || !Array.isArray(store.players) || !Array.isArray(store.matches)) {
    throw new Error("Choose a complete Tennis Tracker JSON backup with players and matches.");
  }
  if (!Number.isInteger(store.version) || store.version < 1 || store.version > maxVersion) {
    throw new Error(`Unsupported backup version. This app supports versions 1-${maxVersion}.`);
  }
  toRecords(store);
  return summarize(store);
}

export function summarize(store) {
  const collections = Object.fromEntries(Object.entries(store)
    .filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length]));
  return {
    collections,
    points: (store.matches || []).reduce((total, match) => total + (match.pointLog || []).length, 0),
    localFiles: (store.tacticalVideos || []).filter(item => item.source !== "youtube" && !item.url && !item.embedUrl).length
      + (store.printOutFiles || []).length
      + (store.technicalVideoAnalyses || []).filter(item => item.audioId || item.analysisVideoId).length
  };
}

export function toRecords(store) {
  const records = {};
  const meta = {};
  for (const [collection, value] of Object.entries(store)) {
    if (reserved.has(collection) || collection.length > 100) throw new Error(`Unsupported collection: ${collection}`);
    if (collection === "lastSavedAt") continue;
    if (!Array.isArray(value)) {
      meta[collection] = value;
      continue;
    }
    const order = [];
    for (const item of value) {
      const id = typeof item === "string" ? `text:${item}` : item?.id;
      if (typeof id !== "string" || !id || id.length > 500) {
        throw new Error(`A record in ${collection} has a missing or invalid ID.`);
      }
      const key = recordKey(collection, id);
      if (Object.hasOwn(records, key)) throw new Error(`Duplicate ID in ${collection}: ${id}`);
      const data = structuredClone(item);
      if (collection === "matches") delete data.autosaveDraft;
      assertTextOnly(data);
      records[key] = { collection, id, data };
      order.push(id);
    }
    records[recordKey("__order", collection)] = { collection: "__order", id: collection, data: order };
  }
  assertTextOnly(meta);
  records[recordKey("__meta", "store")] = { collection: "__meta", id: "store", data: meta };
  return records;
}

export function fromRecords(records) {
  const store = structuredClone(records[recordKey("__meta", "store")]?.data);
  if (!store || typeof store !== "object") throw new Error("Cloud data is missing its workspace metadata.");
  for (const record of Object.values(records)) {
    if (record.data === null || record.collection !== "__order") continue;
    if (reserved.has(record.id) || !Array.isArray(record.data)) throw new Error("Invalid cloud collection order.");
    const seen = new Set();
    store[record.id] = [];
    for (const id of record.data) {
      const key = recordKey(record.id, id);
      if (seen.has(key)) throw new Error("Duplicate cloud record in collection order.");
      seen.add(key);
      const child = records[key];
      if (child && child.data !== null) store[record.id].push(structuredClone(child.data));
    }
    // A concurrent addition may not yet be included in this device's ordering record.
    for (const child of Object.values(records)) {
      if (child.collection === record.id && child.data !== null && !seen.has(recordKey(child.collection, child.id))) {
        store[record.id].push(structuredClone(child.data));
      }
    }
  }
  validateBackup(store);
  for (const record of Object.values(records)) {
    if (record.data !== null && !["__meta", "__order"].includes(record.collection)
      && !Object.hasOwn(store, record.collection)) {
      throw new Error(`Cloud data is missing collection metadata for ${record.collection}.`);
    }
  }
  return store;
}

function comparable(record) {
  if (!record || record.data === null) return null;
  const data = structuredClone(record.data);
  if (record.collection === "matches") {
    delete data.updatedAt;
    delete data.autosaveDraft;
  }
  return canonical(data);
}

export function equalRecord(a, b) {
  return comparable(a) === comparable(b);
}

export function changesBetween(base, local) {
  const changes = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (equalRecord(base[key], local[key])) continue;
    const record = local[key] || base[key];
    changes.push({ collection: record.collection, id: record.id, data: local[key]?.data ?? null });
  }
  return changes;
}

export function applyChanges(base, changes) {
  const records = structuredClone(base);
  for (const record of changes) {
    if (!record || typeof record.collection !== "string" || typeof record.id !== "string"
      || !Object.hasOwn(record, "data")) throw new Error("Invalid cloud response record.");
    const key = recordKey(record.collection, record.id);
    if (record.data === null) delete records[key];
    else records[key] = structuredClone(record);
  }
  return records;
}

export function mergeRecords(base, local, remote, choice) {
  const merged = {};
  const conflicts = [];
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const localChanged = !equalRecord(base[key], local[key]);
    const remoteChanged = !equalRecord(base[key], remote[key]);
    const conflict = localChanged && remoteChanged && !equalRecord(local[key], remote[key]);
    if (conflict) conflicts.push(local[key] || remote[key] || base[key]);
    const selected = conflict
      ? (choice === "cloud" ? remote[key] : local[key])
      : (localChanged ? local[key] : remote[key]);
    if (selected) merged[key] = structuredClone(selected);
  }
  return { merged, conflicts };
}

export function preserveLocalDrafts(store, previous) {
  const byId = new Map((previous.matches || []).map(match => [match.id, match]));
  for (const match of store.matches || []) {
    const old = byId.get(match.id);
    if (old?.autosaveDraft && equalRecord(
      { collection: "matches", data: old }, { collection: "matches", data: match }
    )) match.autosaveDraft = structuredClone(old.autosaveDraft);
  }
  return store;
}

export function verifyRestored(expected, actual) {
  const before = toRecords(expected);
  const after = toRecords(actual);
  if (Object.keys(before).length !== Object.keys(after).length) {
    throw new Error("Restore verification failed: the record counts do not match.");
  }
  for (const [key, record] of Object.entries(before)) {
    if (!equalRecord(record, after[key])) {
      throw new Error(`Restore verification failed for ${record.collection}/${record.id}. Original backup was not changed.`);
    }
  }
  return summarize(actual);
}

export function validateConfig(config) {
  if (!config.supabaseUrl && !config.supabaseKey) return false;
  let url;
  try { url = new URL(config.supabaseUrl); } catch { throw new Error("Invalid Supabase URL in config.js."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || (url.pathname !== "/" && url.pathname !== "")) throw new Error("Supabase URL must be an HTTPS project origin.");
  const key = config.supabaseKey;
  if (typeof key !== "string" || !key) throw new Error("Add the Supabase public key to config.js.");
  if (key.startsWith("sb_publishable_")) return true;
  try {
    const payload = JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (payload.role === "anon") return true;
  } catch {
    throw new Error("Use a Supabase publishable key or legacy anon key, never a secret/service-role key.");
  }
  throw new Error("Use a Supabase publishable key or legacy anon key, never a secret/service-role key.");
}
