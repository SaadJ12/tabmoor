// User-level edits to saved sessions. Each destructive action takes a throttled safety
// snapshot first. Cross-session moves add to the destination before removing from the source,
// so a failure part-way can leave a duplicate but never a lost tab.
import { makeTab, isSavableUrl, cleanTags, cleanColor, cleanNote } from './model.js';
import { snapshotBeforeChange } from './backup.js';

function locate(session, tabId) {
  for (let wi = 0; wi < session.windows.length; wi++) {
    const ti = session.windows[wi].tabs.findIndex((t) => t.id === tabId);
    if (ti !== -1) return { windowIndex: wi, tabIndex: ti };
  }
  return null;
}

export async function renameSession(store, id, name, now = Date.now()) {
  const clean = String(name ?? '').trim().slice(0, 200);
  if (!clean) return null;
  return store.updateSession(id, (s) => {
    s.name = clean;
  }, now);
}

// Tags, colour and note. Only the fields given are changed.
export function updateDetails(store, id, { tags, color, note } = {}, now = Date.now()) {
  return store.updateSession(id, (s) => {
    if (tags !== undefined) s.tags = cleanTags(tags);
    if (color !== undefined) s.color = cleanColor(color);
    if (note !== undefined) s.note = cleanNote(note);
  }, now);
}

export async function deleteSession(store, id, now = Date.now()) {
  await snapshotBeforeChange(store, now);
  return store.softDeleteSession(id, now);
}

export async function removeTab(store, sessionId, tabId, now = Date.now()) {
  await snapshotBeforeChange(store, now);
  let removed = null;
  const updated = await store.updateSession(sessionId, (s) => {
    const at = locate(s, tabId);
    if (!at) return false;
    [removed] = s.windows[at.windowIndex].tabs.splice(at.tabIndex, 1);
    removed = { tab: removed, ...at };
  }, now);
  return updated && removed ? { session: updated, ...removed } : null;
}

// Puts a tab removed by removeTab back where it was, bringing the session out of the trash
// if removing that tab had emptied it.
export async function undoRemoveTab(store, sessionId, removed, now = Date.now()) {
  return store.updateSession(sessionId, (s) => {
    while (s.windows.length <= removed.windowIndex) s.windows.push({ tabs: [] });
    const tabs = s.windows[removed.windowIndex].tabs;
    tabs.splice(Math.min(removed.tabIndex, tabs.length), 0, removed.tab);
    s.deletedAt = null;
  }, now);
}

// Inserts a tab (plain {url,title,pinned} or a full tab). beforeTabId places it before that tab;
// otherwise it is appended to the last window.
export async function insertTab(store, sessionId, tabLike, { beforeTabId = null, now = Date.now() } = {}) {
  if (!isSavableUrl(tabLike.url)) return null;
  const tab = tabLike.id ? { ...tabLike } : makeTab(tabLike);
  let landed = null;
  const updated = await store.updateSession(sessionId, (s) => {
    const at = beforeTabId ? locate(s, beforeTabId) : null;
    if (at) {
      const neighbour = s.windows[at.windowIndex].tabs[at.tabIndex];
      tab.groupId = neighbour.groupId;
      tab.pinned = neighbour.pinned ? tab.pinned : false;
      s.windows[at.windowIndex].tabs.splice(at.tabIndex, 0, tab);
      landed = at;
    } else {
      if (!s.windows.length) s.windows.push({ tabs: [] });
      const w = s.windows.length - 1;
      tab.groupId = null;
      tab.active = false;
      s.windows[w].tabs.push(tab);
      landed = { windowIndex: w, tabIndex: s.windows[w].tabs.length - 1 };
    }
    tab.active = false;
  }, now);
  return updated ? { session: updated, tab, ...landed } : null;
}

export async function insertTabs(store, sessionId, tabs, { now = Date.now() } = {}) {
  let added = 0;
  for (const t of tabs) {
    if (await insertTab(store, sessionId, t, { now })) added += 1;
  }
  return added;
}

export async function moveTab(store, { fromSessionId, tabId, toSessionId, beforeTabId = null }, now = Date.now()) {
  if (beforeTabId === tabId) return null;
  await snapshotBeforeChange(store, now);
  if (fromSessionId === toSessionId) {
    let moved = false;
    const updated = await store.updateSession(fromSessionId, (s) => {
      const from = locate(s, tabId);
      if (!from) return false;
      const [tab] = s.windows[from.windowIndex].tabs.splice(from.tabIndex, 1);
      const to = beforeTabId ? locate(s, beforeTabId) : null;
      if (to) {
        const neighbour = s.windows[to.windowIndex].tabs[to.tabIndex];
        tab.groupId = neighbour.groupId;
        s.windows[to.windowIndex].tabs.splice(to.tabIndex, 0, tab);
      } else {
        const w = s.windows.length - 1;
        tab.groupId = null;
        s.windows[w].tabs.push(tab);
      }
      moved = true;
    }, now);
    return updated && moved ? updated : null;
  }

  const source = await store.getSession(fromSessionId);
  const at = source && locate(source, tabId);
  if (!at) return null;
  const tab = source.windows[at.windowIndex].tabs[at.tabIndex];
  const inserted = await insertTab(store, toSessionId, { ...tab, id: undefined }, { beforeTabId, now });
  if (!inserted) return null;
  await store.updateSession(fromSessionId, (s) => {
    const loc = locate(s, tabId);
    if (!loc) return false;
    s.windows[loc.windowIndex].tabs.splice(loc.tabIndex, 1);
  }, now);
  return inserted.session;
}

// Removes repeated addresses within a session, keeping the first occurrence of each.
export async function dedupeSession(store, sessionId, now = Date.now()) {
  await snapshotBeforeChange(store, now);
  let removed = 0;
  await store.updateSession(sessionId, (s) => {
    const seen = new Set();
    for (const w of s.windows) {
      w.tabs = w.tabs.filter((t) => {
        if (seen.has(t.url)) {
          removed += 1;
          return false;
        }
        seen.add(t.url);
        return true;
      });
    }
    if (!removed) return false;
  }, now);
  return removed;
}

// Turns an auto-save into a manual session so it is no longer trimmed.
export function keepAutosave(store, id, now = Date.now()) {
  return store.updateSession(id, (s) => {
    s.source = 'manual';
    s.name = s.name.replace(/^Auto-save,\s*/, '');
  }, now);
}

export async function savedUrlSet(store) {
  const sessions = await store.listSessions();
  const set = new Set();
  for (const s of sessions) for (const w of s.windows) for (const t of w.tabs) set.add(t.url);
  return set;
}

// Replaces a session's tabs and groups with freshly captured ones, keeping its name and id.
// Returns the previous contents so the change can be undone with revertReplace.
export async function replaceWithCaptured(store, sessionId, captured, now = Date.now()) {
  if (!captured?.windows?.length) return null;
  await snapshotBeforeChange(store, now);
  let previous = null;
  const updated = await store.updateSession(sessionId, (s) => {
    previous = { windows: s.windows, groups: s.groups };
    s.windows = captured.windows.map((w) => ({ tabs: w.tabs.map((t) => ({ ...t })) }));
    s.groups = captured.groups.map((g) => ({ ...g }));
  }, now);
  return updated ? { session: updated, previous } : null;
}

export function revertReplace(store, sessionId, previous, now = Date.now()) {
  return store.updateSession(sessionId, (s) => {
    s.windows = previous.windows;
    s.groups = previous.groups;
    s.deletedAt = null;
  }, now);
}
