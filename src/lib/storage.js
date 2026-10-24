// IndexedDB storage. The indexedDB factory is injectable so tests can use a fake one.
//
// Stores:
//   sessions  - one record per session (soft-deleted ones keep a deletedAt timestamp)
//   snapshots - compressed full backups, with their metadata alongside
//   settings  - key/value pairs
import { countTabs } from './model.js';

export const DB_NAME = 'tabmoor';
export const DB_VERSION = 1;

export const DEFAULT_SETTINGS = Object.freeze({
  lazyRestore: true, // open restored tabs as lightweight placeholders that load on first view
  closeAfterSave: false, // close tabs after saving a window
  autosaveEnabled: true,
  autosaveMinutes: 10,
  autosaveKeep: 12,
  snapshotHours: 6,
  trashDays: 30,
  theme: 'system', // 'system' | 'light' | 'dark'
});

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDb(idb, name) {
  return new Promise((resolve, reject) => {
    const request = idb.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('sessions')) {
        const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
        sessions.createIndex('updatedAt', 'updatedAt');
        sessions.createIndex('source', 'source');
      }
      if (!db.objectStoreNames.contains('snapshots')) {
        const snaps = db.createObjectStore('snapshots', { keyPath: 'id' });
        snaps.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Database upgrade blocked by another open connection'));
  });
}

export async function openStore({ indexedDB: idb = globalThis.indexedDB, name = DB_NAME } = {}) {
  const db = await openDb(idb, name);

  // Runs fn(stores) inside one transaction and resolves with fn's result once the
  // transaction has committed, so callers never see half-written data.
  function run(storeNames, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      const stores = Object.fromEntries(storeNames.map((n) => [n, tx.objectStore(n)]));
      let result;
      let failed = false;
      Promise.resolve()
        .then(() => fn(stores))
        .then((r) => {
          result = r;
        })
        .catch((err) => {
          failed = true;
          try {
            tx.abort();
          } catch {
            /* already finished */
          }
          reject(err);
        });
      tx.oncomplete = () => {
        if (!failed) resolve(result);
      };
      tx.onerror = () => {
        if (!failed) reject(tx.error);
      };
      tx.onabort = () => {
        if (!failed) reject(tx.error ?? new Error('Transaction aborted'));
      };
    });
  }

  const store = {
    db,

    close() {
      db.close();
    },

    // ---- sessions -------------------------------------------------------

    putSession(session) {
      return run(['sessions'], 'readwrite', ({ sessions }) => promisify(sessions.put(session)).then(() => session));
    },

    putSessions(list) {
      return run(['sessions'], 'readwrite', async ({ sessions }) => {
        for (const s of list) await promisify(sessions.put(s));
        return list.length;
      });
    },

    getSession(id) {
      return run(['sessions'], 'readonly', ({ sessions }) => promisify(sessions.get(id)));
    },

    // opts.trash: true returns only soft-deleted sessions, false (default) only live ones.
    async listSessions({ trash = false, source } = {}) {
      const all = await run(['sessions'], 'readonly', ({ sessions }) => promisify(sessions.getAll()));
      return all.filter((s) => (trash ? s.deletedAt != null : s.deletedAt == null) && (!source || s.source === source));
    },

    listAllSessions() {
      return run(['sessions'], 'readonly', ({ sessions }) => promisify(sessions.getAll()));
    },

    // Atomically read, change and write one session. The mutator edits the session in place
    // and may return false to cancel. Resolves with the updated session, or null if
    // the session does not exist or the change was cancelled.
    updateSession(id, mutator, now = Date.now()) {
      return run(['sessions'], 'readwrite', async ({ sessions }) => {
        const session = await promisify(sessions.get(id));
        if (!session) return null;
        if (mutator(session) === false) return null;
        session.windows = session.windows.filter((w) => w.tabs.length > 0);
        session.tabCount = countTabs(session.windows);
        if (session.tabCount === 0 && session.deletedAt == null) session.deletedAt = now; // emptied: send to trash
        session.updatedAt = now;
        await promisify(sessions.put(session));
        return session;
      });
    },

    softDeleteSession(id, now = Date.now()) {
      return store.updateSession(id, (s) => {
        s.deletedAt = now;
      }, now);
    },

    undeleteSession(id, now = Date.now()) {
      return store.updateSession(id, (s) => {
        s.deletedAt = null;
      }, now);
    },

    markOpened(id, now = Date.now()) {
      return run(['sessions'], 'readwrite', async ({ sessions }) => {
        const s = await promisify(sessions.get(id));
        if (!s) return null;
        s.lastOpenedAt = now; // opening a session does not count as editing it
        await promisify(sessions.put(s));
        return s;
      });
    },

    // Deleting for good leaves a tombstone (id and time) so folder sync does not bring the session
    // back from another computer. Auto-saves are not synced, so they leave none.
    async purgeSession(id, now = Date.now()) {
      const doomed = await run(['sessions'], 'readwrite', async ({ sessions }) => {
        const s = await promisify(sessions.get(id));
        await promisify(sessions.delete(id));
        return s;
      });
      if (doomed && doomed.source !== 'auto') await store.addTombstones([id], now);
    },

    async addTombstones(ids, now = Date.now()) {
      if (!ids.length) return;
      const keepFrom = now - 120 * 24 * 3600 * 1000;
      const current = ((await store.getMeta('tombstones', [])) ?? []).filter((t) => t.at >= keepFrom && !ids.includes(t.id));
      await store.setMeta('tombstones', [...current, ...ids.map((id) => ({ id, at: now }))]);
    },

    // Permanently removes sessions that have been in the trash longer than maxAgeMs.
    async purgeTrashOlderThan(maxAgeMs, now = Date.now()) {
      const ids = await run(['sessions'], 'readwrite', async ({ sessions }) => {
        const all = await promisify(sessions.getAll());
        const gone = [];
        for (const s of all) {
          if (s.deletedAt != null && now - s.deletedAt > maxAgeMs) {
            await promisify(sessions.delete(s.id));
            if (s.source !== 'auto') gone.push(s.id);
          }
        }
        return gone;
      });
      await store.addTombstones(ids, now);
      return ids.length;
    },

    async emptyTrash(now = Date.now()) {
      const ids = await run(['sessions'], 'readwrite', async ({ sessions }) => {
        const all = await promisify(sessions.getAll());
        const gone = [];
        for (const s of all) {
          if (s.deletedAt != null) {
            await promisify(sessions.delete(s.id));
            if (s.source !== 'auto') gone.push(s.id);
          }
        }
        return gone;
      });
      await store.addTombstones(ids, now);
      return ids.length;
    },

    // Auto-saves are disposable: keep only the newest `keep` and delete the rest outright.
    trimAutosaves(keep) {
      return run(['sessions'], 'readwrite', async ({ sessions }) => {
        const all = (await promisify(sessions.getAll())).filter((s) => s.source === 'auto');
        all.sort((a, b) => b.createdAt - a.createdAt);
        const doomed = all.slice(Math.max(0, keep));
        for (const s of doomed) await promisify(sessions.delete(s.id));
        return doomed.length;
      });
    },

    // ---- snapshots ------------------------------------------------------

    putSnapshot(snapshot) {
      return run(['snapshots'], 'readwrite', ({ snapshots }) => promisify(snapshots.put(snapshot)).then(() => snapshot));
    },

    getSnapshot(id) {
      return run(['snapshots'], 'readonly', ({ snapshots }) => promisify(snapshots.get(id)));
    },

    // Metadata only: the compressed payload is left out so listing stays cheap.
    async listSnapshots() {
      const all = await run(['snapshots'], 'readonly', ({ snapshots }) => promisify(snapshots.getAll()));
      return all
        .map(({ data, ...meta }) => meta)
        .sort((a, b) => b.createdAt - a.createdAt);
    },

    deleteSnapshot(id) {
      return run(['snapshots'], 'readwrite', ({ snapshots }) => promisify(snapshots.delete(id)));
    },

    // ---- settings -------------------------------------------------------

    async getSettings() {
      const rows = await run(['settings'], 'readonly', ({ settings }) => promisify(settings.getAll()));
      const out = { ...DEFAULT_SETTINGS };
      for (const { key, value } of rows) {
        if (key in DEFAULT_SETTINGS && typeof value === typeof DEFAULT_SETTINGS[key]) out[key] = value;
      }
      return out;
    },

    // Small internal records (last backup time, last auto-save fingerprint, last error).
    async getMeta(key, fallback = null) {
      const row = await run(['settings'], 'readonly', ({ settings }) => promisify(settings.get(`meta.${key}`)));
      return row ? row.value : fallback;
    },

    setMeta(key, value) {
      return run(['settings'], 'readwrite', ({ settings }) => promisify(settings.put({ key: `meta.${key}`, value })));
    },

    setSettings(partial) {
      return run(['settings'], 'readwrite', async ({ settings }) => {
        for (const [key, value] of Object.entries(partial)) {
          if (!(key in DEFAULT_SETTINGS) || typeof value !== typeof DEFAULT_SETTINGS[key]) continue;
          await promisify(settings.put({ key, value }));
        }
      }).then(() => store.getSettings());
    },
  };

  return store;
}
