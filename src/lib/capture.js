// Reads the browser's open windows and tabs into session data, and saves them.
// The extension API object is passed in (chrome in production, a fake in tests).
import { makeTab, makeSession, isSavableUrl, unwrapLazyUrl } from './model.js';

function groupKey(id) {
  return `g${id}`;
}

// scope: 'window' captures one window (windowId, or the current one); 'all' captures every
// normal, non-incognito window. Incognito windows are never read.
export async function captureWindows(api, { scope = 'window', windowId } = {}) {
  let wins;
  if (scope === 'all') {
    wins = await api.windows.getAll({ populate: true });
  } else {
    wins = [windowId != null ? await api.windows.get(windowId, { populate: true }) : await api.windows.getLastFocused({ populate: true })];
  }
  wins = wins.filter((w) => w && w.type === 'normal' && !w.incognito);

  let allGroups = [];
  try {
    allGroups = await api.tabGroups.query({});
  } catch {
    /* tab groups unavailable */
  }
  const groupById = new Map(allGroups.map((g) => [g.id, g]));
  const selfPrefix = api.runtime.getURL('');

  const windows = [];
  const usedGroups = new Map();
  const tabIds = []; // chrome tab ids that were captured, with pinned ones flagged
  for (const w of wins) {
    const tabs = [];
    const ordered = [...(w.tabs ?? [])].sort((a, b) => a.index - b.index);
    for (const t of ordered) {
      const url = unwrapLazyUrl(t.url || t.pendingUrl || '');
      if (!isSavableUrl(url)) continue;
      if (url.startsWith(selfPrefix)) continue; // our own pages are not worth saving
      let groupId = null;
      if (t.groupId != null && t.groupId >= 0 && groupById.has(t.groupId)) {
        groupId = groupKey(t.groupId);
        if (!usedGroups.has(t.groupId)) {
          const g = groupById.get(t.groupId);
          usedGroups.set(t.groupId, { id: groupId, title: g.title ?? '', color: g.color ?? 'grey', collapsed: Boolean(g.collapsed) });
        }
      }
      tabs.push(makeTab({ url, title: t.title ?? '', pinned: t.pinned, active: t.active, groupId }));
      tabIds.push({ id: t.id, pinned: Boolean(t.pinned), windowId: w.id });
    }
    if (tabs.length) windows.push({ tabs });
  }
  return { windows, groups: [...usedGroups.values()], tabIds };
}

// Saves open tabs as a new session. Returns null if there was nothing to save.
export async function saveOpenTabs(store, api, { scope = 'window', windowId, name, closeAfter = false, source = 'manual', now = Date.now() } = {}) {
  const captured = await captureWindows(api, { scope, windowId });
  if (!captured.windows.length) return null;
  const session = makeSession({ name, windows: captured.windows, groups: captured.groups, source, now });
  await store.putSession(session);

  if (closeAfter) {
    // Keep each window alive with a manager tab, and keep pinned tabs open (they are still saved).
    const toClose = captured.tabIds.filter((t) => !t.pinned).map((t) => t.id);
    const windowIds = [...new Set(captured.tabIds.map((t) => t.windowId))];
    for (const wid of windowIds) {
      await api.tabs.create({ windowId: wid, url: api.runtime.getURL('pages/manager.html'), active: true });
    }
    if (toClose.length) await api.tabs.remove(toClose);
  }
  return session;
}
