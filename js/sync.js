// Cloud sync for the expense tracker: Google sign-in + Firestore (Firebase).
//
// How it works, in short:
//  - The app keeps using localStorage, so it is fast and works offline.
//  - This file watches for changes and copies them to Firestore, and copies other
//    devices' changes back in.
//  - Each expense is its own document: users/<uid>/expenses/<id>.
//    Budget and custom categories live in users/<uid>/settings/main.
//  - Deleted expenses stay in the cloud as small "deleted" markers so other devices hear about it.
//  - If the same expense is changed on two devices, the newest edit wins. Before a change is
//    written, the cloud copy is checked, so an older edit can never overwrite a newer one.

// Firebase is loaded from Google's CDN. If the first version cannot be loaded, the next one is tried.
const SDK_VERSIONS = ['13.3.0', '12.17.1'];
const STATE_KEY = 'expense-tracker:sync';
const SDK_CACHE = 'expense-tracker-sdk-v1'; // the same name is used in sw.js
const PUSH_DELAY_MS = 800;
const RETRY_MS = 30000;
const TX_SIZE = 100; // documents per transaction (Firestore allows up to 500)
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function signature(e) {
  return [e.date, e.amount, e.category, e.note].join('|');
}

function settingsSignature(data) {
  return JSON.stringify([data.budget, data.categories]);
}

function freshState() {
  // meta:  expense id -> { sig, at, synced }   what we last saw / sent for each expense
  // tombs: expense id -> { at, synced }        expenses deleted here that the cloud may not know yet
  // maxAt: the newest edit time seen anywhere, so new edits always sort after it even if this clock is slow
  return { uid: null, cursor: 0, maxAt: 0, meta: {}, tombs: {}, settings: null, mergeSettings: false };
}

// All the sync logic lives here. It gets the app, the Firebase functions and the storage
// passed in, which keeps it easy to test without a real network.
export function createSync(deps) {
  const app = deps.app;
  const sdk = deps.sdk;
  const storage = deps.storage;
  const onUi = deps.onUi || function () {};
  const now = deps.now || Date.now;
  const online = deps.online || function () { return true; };
  const pushDelay = deps.pushDelay !== undefined ? deps.pushDelay : PUSH_DELAY_MS;

  let state = loadState();
  let user = null;
  let unsubs = [];
  let loaded = { exp: false, set: false };
  let ready = false;
  let pushing = false;
  let pushTimer = null;
  let lastSynced = 0;

  // ---------- Small helpers ----------
  function loadState() {
    try {
      const saved = JSON.parse(storage.getItem(STATE_KEY));
      if (saved && typeof saved === 'object') return Object.assign(freshState(), saved);
    } catch (err) { /* start fresh */ }
    return freshState();
  }

  function saveState() {
    try { storage.setItem(STATE_KEY, JSON.stringify(state)); } catch (err) { /* ignore */ }
  }

  function emit(phase, message) {
    onUi({ phase: phase, message: message || '', email: user ? (user.email || '') : '', displayName: user ? (user.displayName || '') : '', photoURL: user ? (user.photoURL || '') : '', lastSynced: lastSynced });
  }

  function handleError(err) {
    const code = err && err.code ? String(err.code) : '';
    if (code === 'permission-denied') {
      emit('error', 'Permission denied. Check that your Firestore rules are published.');
    } else if (code === 'unavailable') {
      emit('offline');
    } else {
      emit('error', 'Sync problem' + (code ? ' (' + code + ')' : '') + '. It will try again.');
    }
  }

  // ---------- Noticing local changes ----------
  // Compare what is in the app with what we last synced. Anything new or different is queued.
  function scan() {
    const data = app.getData();
    const stamp = Math.max(now(), (state.maxAt || 0) + 1);
    const seen = new Set();
    let stamped = false;

    data.expenses.forEach(function (e) {
      const id = String(e.id);
      seen.add(id);
      const sig = signature(e);
      const m = state.meta[id];
      if (!m || m.sig !== sig) {
        // A brand new item keeps its creation time (the id) so older cloud edits are not hidden by it
        const edited = !!(m || state.tombs[id]);
        const at = edited ? stamp : (Number(e.id) || stamp);
        if (edited) stamped = true;
        state.meta[id] = { sig: sig, at: at, synced: false };
        delete state.tombs[id];
      }
    });

    Object.keys(state.meta).forEach(function (id) {
      if (!seen.has(id)) {
        state.tombs[id] = { at: stamp, synced: false };
        stamped = true;
        delete state.meta[id];
      }
    });

    const sSig = settingsSignature(data);
    if (!state.settings || state.settings.sig !== sSig) {
      state.settings = { sig: sSig, at: stamp, synced: false };
      stamped = true;
    }
    if (stamped) state.maxAt = stamp;
    saveState();
  }

  function hasUnsynced() {
    return Object.keys(state.meta).some(function (id) { return !state.meta[id].synced; }) ||
      Object.keys(state.tombs).some(function (id) { return !state.tombs[id].synced; }) ||
      !!(state.settings && !state.settings.synced);
  }

  // First time this account is used on this device: send everything we have, ask for everything they have
  function resetForNewUser(uid) {
    state.uid = uid;
    state.cursor = 0;
    state.tombs = {};
    Object.keys(state.meta).forEach(function (id) { state.meta[id].synced = false; });
    if (state.settings) state.settings.synced = false;
    state.mergeSettings = true;
    saveState();
  }

  // ---------- Taking in changes from the cloud ----------
  function cleanRemote(id, r) {
    const n = Number(id);
    const amount = Number(r.amount);
    if (!Number.isFinite(n) || !Number.isFinite(amount) || amount <= 0) return null;
    if (typeof r.date !== 'string' || !DATE_RE.test(r.date)) return null;
    return {
      id: n,
      amount: Math.round(amount * 100) / 100,
      category: typeof r.category === 'string' && r.category ? r.category.slice(0, 40) : 'Other',
      note: typeof r.note === 'string' ? r.note.slice(0, 80) : '',
      date: r.date
    };
  }

  function applyRemoteExpenses(changes) {
    if (!changes.length) return;
    const data = app.getData();
    const byId = new Map(data.expenses.map(function (e) { return [String(e.id), e]; }));
    let changed = false;

    changes.forEach(function (change) {
      const id = change.id;
      const r = change.r;
      const remoteAt = Number(r.editedAt) || 0;
      if (remoteAt > state.maxAt) state.maxAt = remoteAt;
      const m = state.meta[id];
      const t = state.tombs[id];
      const localAt = m && !m.synced ? m.at : (t && !t.synced ? t.at : 0);
      if (localAt > remoteAt) return; // our newer change is waiting to be sent

      if (r.deleted) {
        if (byId.delete(id)) changed = true;
        delete state.meta[id];
        delete state.tombs[id];
        return;
      }

      const e = cleanRemote(id, r);
      if (!e) return;
      const old = byId.get(id);
      if (!old || signature(old) !== signature(e)) changed = true;
      byId.set(id, e);
      state.meta[id] = { sig: signature(e), at: remoteAt, synced: true };
      delete state.tombs[id];
    });

    if (changed) {
      data.expenses = Array.from(byId.values());
      app.applyData(data);
    }
    saveState();
  }

  function applyRemoteSettings(r) {
    const local = app.getData();
    const remoteBudget = Number(r.budget) > 0 ? Number(r.budget) : 0;
    const remoteCats = app.sanitizeCategories(r.categories);
    const remoteAt = Number(r.editedAt) || 0;
    if (remoteAt > state.maxAt) state.maxAt = remoteAt;
    const remoteSig = settingsSignature({ budget: remoteBudget, categories: remoteCats });

    if (state.mergeSettings) {
      // First time with this account on this device: combine both sides instead of picking one
      state.mergeSettings = false;
      const have = new Set(local.categories.map(function (c) { return c.name.toLowerCase(); }));
      const extra = remoteCats.filter(function (c) { return !have.has(c.name.toLowerCase()); });
      const merged = {
        budget: local.budget || remoteBudget,
        categories: app.sanitizeCategories(local.categories.concat(extra))
      };
      if (settingsSignature(merged) !== settingsSignature(local)) {
        local.budget = merged.budget;
        local.categories = merged.categories;
        app.applyData(local);
      }
      const afterSig = settingsSignature(app.getData());
      if (afterSig === remoteSig) {
        state.settings = { sig: afterSig, at: remoteAt, synced: true };
      } else {
        // The merged result differs from the cloud copy, so send it, with an edit time newer than anything seen
        const stamp = Math.max(now(), (state.maxAt || 0) + 1);
        state.maxAt = stamp;
        state.settings = { sig: afterSig, at: stamp, synced: false };
      }
      saveState();
      return;
    }

    const localAt = state.settings && !state.settings.synced ? state.settings.at : 0;
    if (localAt > remoteAt) return;

    if (settingsSignature(local) !== remoteSig) {
      local.budget = remoteBudget;
      local.categories = remoteCats;
      app.applyData(local);
    }
    state.settings = { sig: settingsSignature(app.getData()), at: remoteAt, synced: true };
    saveState();
  }

  // ---------- Sending local changes to the cloud ----------
  function schedulePush(delay) {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, delay === undefined ? pushDelay : delay);
  }

  function finishSynced() {
    lastSynced = now();
    emit(online() ? 'synced' : 'offline');
  }

  async function push() {
    if (!user || !ready || pushing) return;
    scan();

    const uid = user.uid;
    const jobs = [];
    Object.keys(state.meta).forEach(function (id) {
      if (!state.meta[id].synced) jobs.push({ kind: 'exp', id: id, at: state.meta[id].at });
    });
    Object.keys(state.tombs).forEach(function (id) {
      if (!state.tombs[id].synced) jobs.push({ kind: 'tomb', id: id, at: state.tombs[id].at });
    });
    const settingsJob = state.settings && !state.settings.synced ? { at: state.settings.at } : null;

    if (!jobs.length && !settingsJob) {
      finishSynced();
      return;
    }

    pushing = true;
    emit(online() ? 'syncing' : 'offline');

    try {
      const data = app.getData();
      const byId = new Map(data.expenses.map(function (e) { return [String(e.id), e]; }));

      for (let i = 0; i < jobs.length; i += TX_SIZE) {
        const chunk = jobs.slice(i, i + TX_SIZE);

        await sdk.runTransaction(sdk.db, async function (tx) {
          const refs = chunk.map(function (job) { return sdk.doc(sdk.db, 'users', uid, 'expenses', job.id); });
          const snaps = await Promise.all(refs.map(function (ref) { return tx.get(ref); }));

          chunk.forEach(function (job, k) {
            job.skip = false;
            const remote = snaps[k].exists() ? snaps[k].data() : null;
            // The cloud already has a newer version: leave it. It reaches us through the listener.
            if (remote && (Number(remote.editedAt) || 0) > job.at) return;

            if (job.kind === 'exp') {
              const e = byId.get(job.id);
              if (!e) { job.skip = true; return; }
              tx.set(refs[k], {
                amount: e.amount, category: e.category, note: e.note, date: e.date,
                deleted: false, editedAt: job.at, syncedAt: sdk.serverTimestamp()
              });
            } else {
              tx.set(refs[k], { deleted: true, editedAt: job.at, syncedAt: sdk.serverTimestamp() });
            }
          });
        });

        chunk.forEach(function (job) {
          if (job.skip) return;
          if (job.kind === 'exp') {
            const m = state.meta[job.id];
            if (m && m.at === job.at) m.synced = true;
          } else {
            const t = state.tombs[job.id];
            if (t && t.at === job.at) delete state.tombs[job.id];
          }
        });
        saveState();
      }

      if (settingsJob) {
        await sdk.runTransaction(sdk.db, async function (tx) {
          const ref = sdk.doc(sdk.db, 'users', uid, 'settings', 'main');
          const snap = await tx.get(ref);
          const remote = snap.exists() ? snap.data() : null;
          if (remote && (Number(remote.editedAt) || 0) > settingsJob.at) return;
          const latest = app.getData();
          tx.set(ref, {
            budget: latest.budget, categories: latest.categories,
            editedAt: settingsJob.at, syncedAt: sdk.serverTimestamp()
          });
        });
        if (state.settings && state.settings.at === settingsJob.at) state.settings.synced = true;
        saveState();
      }
    } catch (err) {
      pushing = false;
      handleError(err);
      schedulePush(RETRY_MS);
      return;
    }

    pushing = false;
    scan();
    if (hasUnsynced()) schedulePush(50);
    else finishSynced();
  }

  // ---------- Listening for changes from other devices ----------
  function stopListeners() {
    unsubs.forEach(function (fn) { try { fn(); } catch (err) { /* ignore */ } });
    unsubs = [];
  }

  function maybeReady() {
    if (ready || !loaded.exp || !loaded.set) return;
    ready = true;
    push();
  }

  function startListeners(u) {
    const uid = u.uid;
    const expCol = sdk.collection(sdk.db, 'users', uid, 'expenses');
    // Only documents changed since the last time we looked, so a normal start reads almost nothing
    const q = sdk.query(expCol, sdk.where('syncedAt', '>', sdk.Timestamp.fromMillis(state.cursor)));

    unsubs.push(sdk.onSnapshot(q, function (snap) {
      if (!user || user.uid !== uid) return;
      const changes = [];
      let newest = state.cursor;
      snap.docChanges().forEach(function (ch) {
        if (ch.type === 'removed') return;
        const d = ch.doc;
        if (d.metadata && d.metadata.hasPendingWrites) return; // that is our own write, not sent yet
        const r = d.data();
        const ts = r.syncedAt && typeof r.syncedAt.toMillis === 'function' ? r.syncedAt.toMillis() : 0;
        if (ts > newest) newest = ts;
        changes.push({ id: d.id, r: r });
      });
      applyRemoteExpenses(changes);
      state.cursor = newest;
      saveState();
      loaded.exp = true;
      maybeReady();
    }, handleError));

    unsubs.push(sdk.onSnapshot(sdk.doc(sdk.db, 'users', uid, 'settings', 'main'), function (snap) {
      if (!user || user.uid !== uid) return;
      if (snap.metadata && snap.metadata.hasPendingWrites) return;
      if (snap.exists()) applyRemoteSettings(snap.data());
      loaded.set = true;
      maybeReady();
    }, handleError));
  }

  // ---------- Signing in and out ----------
  function handleUser(u) {
    stopListeners();
    clearTimeout(pushTimer);
    user = u || null;
    ready = false;
    loaded = { exp: false, set: false };

    if (!user) {
      emit('signed-out');
      return;
    }
    scan();
    if (state.uid !== user.uid) resetForNewUser(user.uid);
    emit('connecting');
    startListeners(user);
  }

  async function signIn() {
    try {
      await sdk.signInWithPopup(sdk.auth, new sdk.GoogleAuthProvider());
    } catch (err) {
      const code = err && err.code ? String(err.code) : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/popup-blocked') {
        emit('signed-out', 'The sign-in pop-up was blocked. Allow pop-ups for this site and try again.');
      } else if (code === 'auth/unauthorized-domain') {
        emit('signed-out', 'This website is not allowed in Firebase yet. Add it under Authentication, Settings, Authorized domains.');
      } else {
        emit('signed-out', 'Sign-in failed' + (code ? ' (' + code + ')' : '') + '. Please try again.');
      }
    }
  }

  async function signOut() {
    try { await sdk.signOut(sdk.auth); } catch (err) { handleError(err); }
  }

  function syncNow() {
    if (!user) return;
    scan();
    if (ready) { clearTimeout(pushTimer); push(); } else emit('connecting');
  }

  function connectivityChanged() {
    if (!user) return;
    if (!online()) emit('offline');
    else syncNow();
  }

  function start() {
    app.onChange(function () {
      scan();
      if (ready) schedulePush();
    });
    scan();
    sdk.onAuthStateChanged(sdk.auth, handleUser);
  }

  return {
    start: start,
    signIn: signIn,
    signOut: signOut,
    syncNow: syncNow,
    connectivityChanged: connectivityChanged,
    getState: function () { return state; }
  };
}

// ---------- Page wiring (runs only in the browser, not in tests) ----------
async function boot() {
  const app = window.ExpenseTracker;
  if (!app) return;

  const $ = function (id) { return document.getElementById(id); };
  const ui = {
    text: $('sync-text'), account: $('sync-account'), status: $('sync-status'),
    signIn: $('signin-btn'), syncNow: $('syncnow-btn'), signOut: $('signout-btn'),
    profileName: $('sidebar-name'), profileEmail: $('sidebar-email'), profileAvatar: $('sidebar-avatar')
  };
  if (!ui.status || !ui.signIn) return;

  function show(info) {
    const signedIn = info.phase !== 'signed-out' && info.phase !== 'loading' && info.phase !== 'unavailable';
    ui.signIn.hidden = signedIn;
    ui.syncNow.hidden = !signedIn;
    ui.signOut.hidden = !signedIn;
    ui.account.hidden = !signedIn;
    ui.account.textContent = signedIn ? 'Signed in as ' + info.email : '';
    if (ui.profileName && ui.profileEmail && ui.profileAvatar) {
      const name = signedIn ? (info.displayName || (info.email || '').split('@')[0] || 'Account') : 'Guest';
      ui.profileName.textContent = name;
      ui.profileEmail.textContent = signedIn ? (info.email || '') : 'Sign in to sync your expenses';
      ui.profileAvatar.textContent = name.trim().split(/\s+/).slice(0, 2).map(function (part) { return part.charAt(0); }).join('').toUpperCase() || 'G';
      ui.profileAvatar.style.backgroundImage = signedIn && info.photoURL ? 'url("' + info.photoURL.replace(/["\\]/g, '') + '")' : '';
      ui.profileAvatar.classList.toggle('has-photo', !!(signedIn && info.photoURL));
    }
    ui.status.classList.toggle('data__status--error', info.phase === 'error');
    const busy = info.phase === 'loading' || info.phase === 'connecting' || info.phase === 'syncing';
    ui.status.classList.toggle('is-loading', busy);
    ui.status.setAttribute('aria-busy', busy ? 'true' : 'false');

    let text = '';
    if (info.phase === 'loading') text = 'Loading cloud sync…';
    else if (info.phase === 'unavailable') text = (info.message || 'Cloud sync could not load. Check your connection.') + ' Your expenses are still safe on this device.';
    else if (info.phase === 'signed-out') text = info.message;
    else if (info.phase === 'connecting') text = 'Connecting…';
    else if (info.phase === 'syncing') text = 'Syncing…';
    else if (info.phase === 'synced') {
      text = 'All changes synced' + (info.lastSynced ? ' at ' + new Date(info.lastSynced).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '') + '.';
    } else if (info.phase === 'offline') text = 'You are offline. Changes will sync when you are back online.';
    else if (info.phase === 'error') text = info.message;
    ui.status.textContent = text;
  }

  show({ phase: 'loading' });
  ui.signIn.disabled = true;

  // 1) your Firebase settings file
  let config;
  try {
    config = (await import('./firebase-config.js')).firebaseConfig;
  } catch (err) {
    console.error('Cloud sync: could not load js/firebase-config.js', err);
    show({ phase: 'unavailable', message: 'The file js/firebase-config.js could not be loaded. Check that it is uploaded inside the js folder, next to app.js.' });
    return;
  }

  // 2) the Firebase scripts from Google
  let mods = null;
  for (let i = 0; i < SDK_VERSIONS.length && !mods; i += 1) {
    const base = 'https://www.gstatic.com/firebasejs/' + SDK_VERSIONS[i] + '/';
    try {
      mods = await Promise.all([
        import(base + 'firebase-app.js'),
        import(base + 'firebase-auth.js'),
        import(base + 'firebase-firestore.js')
      ]);
    } catch (err) {
      console.error('Cloud sync: could not load Firebase ' + SDK_VERSIONS[i] + ' from Google', err);
    }
  }
  if (!mods) {
    show({ phase: 'unavailable', message: 'Firebase could not be loaded from Google. Check your connection and turn off any ad or content blocker for this site.' });
    return;
  }

  // 3) start Firebase with your settings
  let sdk;
  try {
    const fbApp = mods[0].initializeApp(config);
    const auth = mods[1];
    const fs = mods[2];
    sdk = {
      auth: auth.getAuth(fbApp),
      db: fs.getFirestore(fbApp),
      onAuthStateChanged: auth.onAuthStateChanged,
      signInWithPopup: auth.signInWithPopup,
      GoogleAuthProvider: auth.GoogleAuthProvider,
      signOut: auth.signOut,
      doc: fs.doc,
      collection: fs.collection,
      query: fs.query,
      where: fs.where,
      onSnapshot: fs.onSnapshot,
      runTransaction: fs.runTransaction,
      serverTimestamp: fs.serverTimestamp,
      Timestamp: fs.Timestamp
    };
  } catch (err) {
    console.error('Cloud sync: Firebase could not start', err);
    show({ phase: 'unavailable', message: 'Firebase could not start (' + (err && err.code ? err.code : 'check the values in js/firebase-config.js') + ').' });
    return;
  }

  // Save Firebase's files for offline starts. sw.js hands them back from this cache.
  if ('caches' in window && 'serviceWorker' in navigator) {
    try {
      const urls = performance.getEntriesByType('resource')
        .map(function (entry) { return entry.name; })
        .filter(function (name) { return name.indexOf('https://www.gstatic.com/firebasejs/') === 0; });
      caches.open(SDK_CACHE).then(function (cache) {
        return Promise.all(urls.map(function (u) { return cache.add(u).catch(function () { /* skip */ }); }));
      }).catch(function () { /* optional */ });
    } catch (err) { /* optional */ }
  }

  const sync = createSync({
    app: app,
    sdk: sdk,
    storage: window.localStorage,
    onUi: show,
    online: function () { return navigator.onLine; }
  });

  ui.signIn.disabled = false;
  ui.signIn.addEventListener('click', function () { sync.signIn(); });
  ui.signOut.addEventListener('click', function () { sync.signOut(); });
  ui.syncNow.addEventListener('click', function () { sync.syncNow(); });
  window.addEventListener('online', sync.connectivityChanged);
  window.addEventListener('offline', sync.connectivityChanged);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) sync.syncNow(); });

  show({ phase: 'signed-out', message: '' });
  sync.start();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') boot();