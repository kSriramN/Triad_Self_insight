"use strict";

const ACCOUNT_STORE = "accountEntries";
const MIGRATION_STORE = "migrations";
const LEGACY_CLAIM = "legacy-check-ins";
const config = window.triadSupabaseConfig || {};
let client;
let account = null;
let session = null;
let syncing = false;
let syncRequested = false;
let ready = false;
let workflow = 0;

function validCloudConfig() {
  try {
    const url = new URL(config.url);
    return url.protocol === "https:" && /^[a-z0-9-]+\.supabase\.co$/.test(url.hostname)
      && url.origin === config.url && /^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey);
  } catch {
    return false;
  }
}

// A row is both the local copy and its durable queue item until acknowledged.
function accountRows(scope) {
  return runTx("readonly", (store) => store.index("scope").getAll(scope), ACCOUNT_STORE);
}

function changeRows(scope, ids, change) {
  return runTx("readwrite", (store) => {
    for (const id of ids) {
      const request = store.get([scope, id]);
      request.onsuccess = () => {
        const row = change(id, request.result);
        if (row) store.put({ ...row, scope });
      };
    }
  }, ACCOUNT_STORE);
}

function queueEntries(scope, list) {
  const entriesById = new Map(list.map((entry) => [entry.id, entry]));
  return changeRows(scope, entriesById.keys(), (id, existing) => {
    if (!existing) return { id, entry: entriesById.get(id), deleted: false, pending: true };
  });
}

function queueDeletes(scope) {
  return runTx("readwrite", (store) => {
    const request = store.index("scope").openCursor(scope);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (!cursor.value.deleted) cursor.update({ ...cursor.value, deleted: true, entry: null, pending: true });
      cursor.continue();
    };
  }, ACCOUNT_STORE);
}

async function refreshJournal(scope = account) {
  const version = workflow;
  const list = await allEntries(scope);
  if (workflow !== version || scope !== account) return;
  entries = list;
  renderHome();
  renderInsights();
  renderCalendar();
}

async function rest(token, method, query, body) {
  const response = await fetch(config.url + "/rest/v1/check_ins?" + new URLSearchParams(query), {
    method,
    headers: {
      apikey: config.publishableKey,
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Prefer: method === "POST" ? "resolution=ignore-duplicates" : "return=minimal",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const error = new Error("Sync request failed");
    error.status = response.status;
    throw error;
  }
  return method === "GET" ? response.json() : undefined;
}

async function syncAccount(scope, credentials, version) {
  const user = credentials.user.id;
  const token = credentials.access_token;
  const current = () => workflow === version && account === scope;
  const pending = (await accountRows(scope)).filter((row) => row.pending);
  const sent = new Set();
  for (const row of pending) {
    if (!current()) return;
    try {
      await rest(token, "POST", { on_conflict: "owner_id,id" }, {
        owner_id: user, id: row.id, entry: row.entry, deleted: row.deleted,
      });
      if (row.deleted) {
        await rest(token, "PATCH", { owner_id: "eq." + user, id: "eq." + row.id, deleted: "eq.false" },
          { deleted: true, entry: null });
      }
      sent.add(row.id);
    } catch (error) {
      // A record the server cannot represent should not hold up other check-ins.
      if (![400, 413, 422].includes(error.status)) throw error;
    }
  }
  let after;
  while (current()) {
    const query = { owner_id: "eq." + user, select: "id,entry,deleted", order: "id.asc", limit: "100" };
    if (after !== undefined) query.id = "gt." + after;
    const page = await rest(token, "GET", query);
    if (!current() || !page.length) break;
    const pageById = new Map(page.map((row) => [row.id, row]));
    await changeRows(scope, pageById.keys(), (id, local) => {
      const remote = pageById.get(id);
      // A delete queued during this request must win over an older live response.
      if (!remote.deleted && (local?.deleted || (local?.pending && !sent.has(id)))) return;
      return { id, entry: remote.entry, deleted: remote.deleted, pending: false };
    });
    after = page.at(-1).id;
  }
  if (!current()) return;
  await refreshJournal(scope);
  const waiting = (await accountRows(scope)).some((row) => row.pending);
  if (current()) $("#syncStatus").textContent = waiting ? "Some check-ins are still saved locally and waiting to sync." : "Check-ins synced.";
}

async function requestSync() {
  if (!account || !session) return;
  if (!navigator.onLine) {
    $("#syncStatus").textContent = "Offline. Check-ins stay on this device until you reconnect.";
    return;
  }
  syncRequested = true;
  if (syncing) return;
  syncing = true;
  try {
    while (syncRequested && account && session) {
      syncRequested = false;
      const version = workflow;
      $("#syncStatus").textContent = "Syncing check-ins…";
      try {
        await syncAccount(account, session, version);
      } catch {
        if (workflow === version) {
          $("#syncStatus").textContent = "Sync unavailable. Local check-ins are kept and will retry.";
        }
      }
    }
  } finally {
    syncing = false;
  }
}

function copyLegacy(scope) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, ACCOUNT_STORE, MIGRATION_STORE], "readwrite");
    const claims = tx.objectStore(MIGRATION_STORE);
    const accounts = tx.objectStore(ACCOUNT_STORE);
    let copied = 0;
    const claim = claims.get(LEGACY_CLAIM);
    claim.onsuccess = () => {
      if (claim.result) return;
      const existing = accounts.index("scope").getAllKeys(scope);
      existing.onsuccess = () => {
        const ids = new Set(existing.result.map(([, id]) => id));
        const legacy = tx.objectStore(STORE).getAll();
        legacy.onsuccess = () => {
          if (!legacy.result.length) return;
          for (const entry of legacy.result) {
            if (ids.has(entry.id)) continue;
            accounts.add({ scope, id: entry.id, entry, deleted: false, pending: true });
            copied++;
          }
          claims.add(scope, LEGACY_CLAIM);
        };
      };
    };
    tx.oncomplete = () => resolve(copied);
    tx.onabort = () => reject(tx.error || new Error("Copy interrupted"));
  });
}

async function showMigration(scope, version) {
  const [claim, count] = await Promise.all([
    runTx("readonly", (store) => store.get(LEGACY_CLAIM), MIGRATION_STORE),
    runTx("readonly", (store) => store.count()),
  ]);
  if (workflow === version) $("#migrateBtn").hidden = Boolean(!scope || claim || !count);
}

function switchAccount(nextSession) {
  session = nextSession;
  const scope = session ? config.url + "/" + session.user.id : null;
  if (ready && scope === account) {
    void requestSync();
    return;
  }
  workflow++;
  const version = workflow;
  ready = true;
  account = scope;
  entries = [];
  resetForm();
  renderHome();
  renderInsights();
  renderCalendar();
  if ($("#view-log").classList.contains("active")) renderNav("home");
  $("#authForm").hidden = Boolean(scope);
  $("#accountActions").hidden = !scope;
  $("#migrateBtn").hidden = true;
  $("#accountEmail").textContent = session?.user.email || "";
  $("#syncStatus").textContent = "";
  $("#importStatus").textContent = "";
  $("#clearBtn").textContent = scope ? "Delete saved account check-ins" : "Delete all local data";
  $("#journalPrivacy").textContent = scope
    ? "Account check-ins sync to Supabase and are cached in this browser for offline use."
    : "Local check-ins stay in this browser. You can sign in to use a separate synced journal.";
  Promise.all([refreshJournal(scope), showMigration(scope, version)]).then(() => {
    if (workflow === version) void requestSync();
  }).catch(() => {
    if (workflow === version) showStorageError("Unable to open check-ins stored in this browser.");
  });
}

async function startCloud() {
  const cloudEnabled = Boolean(config.url || config.publishableKey);
  if (!cloudEnabled) {
    ready = true;
    return;
  }
  $("#cloudSettings").hidden = false;
  if (!validCloudConfig() || !window.supabase) {
    $("#authStatus").textContent = "Account sync is unavailable. Check the Supabase setup and reload.";
    showStorageError("Account sync is unavailable. You are viewing the local journal.");
    ready = true;
    return;
  }
  client = window.supabase.createClient(config.url, config.publishableKey);
  client.auth.onAuthStateChange((event, nextSession) => {
    // Leave the Auth callback before using the network or reading IndexedDB.
    setTimeout(() => switchAccount(nextSession), 0);
  });
  $("#authForm").onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const signUp = event.submitter?.value === "signup";
    const credentials = { email: form.elements.email.value.trim(), password: form.elements.password.value };
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      const result = signUp
        ? await client.auth.signUp({ ...credentials, options: { emailRedirectTo: new URL("./", location.href).href } })
        : await client.auth.signInWithPassword(credentials);
      if (result.error) throw result.error;
      $("#authStatus").textContent = result.data.session ? "Signed in." : "Check your inbox to confirm your email.";
      form.reset();
    } catch {
      $("#authStatus").textContent = signUp
        ? "Could not create the account. Check your email and password and try again."
        : "Could not sign in. Check your credentials and internet connection.";
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  };
  $("#signOutBtn").onclick = async () => {
    try {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
      $("#authStatus").textContent = "Signed out.";
    } catch {
      $("#authStatus").textContent = "Sign-out failed. Reconnect and try again.";
    }
  };
  $("#migrateBtn").onclick = async () => {
    const scope = account;
    const version = workflow;
    if (!scope || !confirm("Copy the existing local check-ins to " + session.user.email + "? The original local entries will be kept.")) return;
    const button = $("#migrateBtn");
    button.disabled = true;
    try {
      const count = await copyLegacy(scope);
      if (version !== workflow) return;
      await refreshJournal(scope);
      await showMigration(scope, version);
      if (version !== workflow) return;
      $("#authStatus").textContent = count ? "Local check-ins copied to this account's sync queue." : "No new local check-ins to copy.";
      void requestSync();
    } catch {
      if (version === workflow) $("#authStatus").textContent = "Copy failed. The original check-ins are still on this device.";
    } finally {
      button.disabled = false;
    }
  };
  $("#syncBtn").onclick = requestSync;
  window.addEventListener("online", requestSync);
  window.addEventListener("offline", requestSync);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void requestSync();
  });
  setInterval(requestSync, 30000);
  const { data } = await client.auth.getSession();
  if (!ready) switchAccount(data.session);
}
