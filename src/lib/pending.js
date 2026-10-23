// Remembers restored tabs that are still unloaded placeholders, so they can be reopened if an
// extension update closes them. Placeholders are extension pages, and the browser closes those
// when the extension reloads. The entries live in IndexedDB because the service worker restarts.
//
// Flow: restore adds entries; a placeholder that loads its real page, or is closed, drops its
// entry; browser startup clears everything (the browser's own session restore brings tabs back
// with new ids, so recovering then would only duplicate them); an extension update recovers
// whatever no longer exists.
import { unwrapLazyUrl } from './model.js';
import { lazyUrl } from './restore.js';

const KEY = 'pendingLazy';
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

function fresh(list, now) {
  return (Array.isArray(list) ? list : []).filter((e) => e && Number.isInteger(e.tabId) && typeof e.url === 'string' && now - e.at <= MAX_AGE_MS);
}

export async function readPending(store, now = Date.now()) {
  return fresh(await store.getMeta(KEY, []), now);
}

export async function addPending(store, placeholders, now = Date.now()) {
  if (!placeholders?.length) return;
  const list = await readPending(store, now);
  const known = new Set(list.map((e) => e.tabId));
  for (const p of placeholders) {
    if (!known.has(p.tabId)) list.push({ tabId: p.tabId, windowId: p.windowId, url: p.url, title: p.title ?? '', pinned: Boolean(p.pinned), at: now });
  }
  await store.setMeta(KEY, list);
}

// Returns true if an entry was removed.
export async function dropPendingTab(store, tabId, now = Date.now()) {
  const list = await readPending(store, now);
  const next = list.filter((e) => e.tabId !== tabId);
  if (next.length === list.length) return false;
  await store.setMeta(KEY, next);
  return true;
}

export function clearPending(store) {
  return store.setMeta(KEY, []);
}

// Reopens tabs that were pending but are now gone, as placeholders again. Skips an entry if its
// tab id still exists or its real address is already open in the browser (so a browser that
// restored its own session is never given duplicates). Always clears the list afterwards.
export async function recoverPending(api, store, now = Date.now()) {
  const list = await readPending(store, now);
  if (!list.length) return { recovered: 0, skipped: 0 };

  const wins = (await api.windows.getAll({ populate: true })).filter((w) => w.type === 'normal' && !w.incognito);
  const liveIds = new Set(wins.flatMap((w) => (w.tabs ?? []).map((t) => t.id)));
  const openUrls = new Set(wins.flatMap((w) => (w.tabs ?? []).map((t) => unwrapLazyUrl(t.url || t.pendingUrl || ''))));
  const winIds = new Set(wins.map((w) => w.id));

  const missing = list.filter((e) => !liveIds.has(e.tabId) && !openUrls.has(e.url));
  const byWindow = new Map();
  for (const e of missing) {
    if (!byWindow.has(e.windowId)) byWindow.set(e.windowId, []);
    byWindow.get(e.windowId).push(e);
  }

  let recovered = 0;
  for (const [windowId, entries] of byWindow) {
    let targetWindow = winIds.has(windowId) ? windowId : null;
    let rest = entries;
    if (targetWindow == null) {
      const [first, ...others] = entries;
      const win = await api.windows.create({ url: lazyUrl(api, first), focused: false });
      targetWindow = win.id;
      recovered += 1;
      rest = others;
    }
    for (const e of rest) {
      try {
        await api.tabs.create({ windowId: targetWindow, url: lazyUrl(api, e), active: false, pinned: e.pinned });
        recovered += 1;
      } catch {
        /* the window may have closed meanwhile; skip */
      }
    }
  }
  await clearPending(store);
  return { recovered, skipped: list.length - missing.length };
}
