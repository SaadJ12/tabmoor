// Workspaces: named sets of windows ("Work", "Research") that you switch between.
//
// A workspace is a session with workspace: true. Switching saves the windows of the active
// workspace back into it, opens the target workspace, and only then closes the old tabs, so a
// failure at any step never loses anything: nothing is closed unless the save was checked and the
// new windows opened. Pinned tabs and pages that cannot be saved (new tab pages, blank pages and
// Tabmoor's own pages) are never closed.
import { makeSession, countTabs } from './model.js';
import { captureWindows } from './capture.js';
import { replaceWithCaptured } from './actions.js';
import { restoreSession } from './restore.js';

export const ACTIVE_KEY = 'activeWorkspace'; // meta: { id, windowIds }

async function liveNormalWindowIds(api) {
  const wins = await api.windows.getAll({ populate: false });
  return wins.filter((w) => w && w.type === 'normal' && !w.incognito).map((w) => w.id);
}

// Captures several windows as one set of windows, groups and tab ids.
async function captureSome(api, windowIds) {
  const out = { windows: [], groups: [], tabIds: [] };
  for (const id of windowIds) {
    const c = await captureWindows(api, { scope: 'window', windowId: id });
    out.windows.push(...c.windows);
    out.groups.push(...c.groups.filter((g) => !out.groups.some((x) => x.id === g.id)));
    out.tabIds.push(...c.tabIds);
  }
  return out;
}

export async function getActiveWorkspace(store) {
  return store.getMeta(ACTIVE_KEY, null);
}

// Saves the given window (or every window) as a new workspace and makes it the active one.
export async function createWorkspace(store, api, { scope = 'window', windowId, name, now = Date.now() } = {}) {
  const windowIds = scope === 'all' ? await liveNormalWindowIds(api) : [windowId ?? (await api.windows.getLastFocused()).id];
  const captured = await captureSome(api, windowIds);
  if (!captured.windows.length) return null;
  const session = makeSession({ name: name || 'New workspace', windows: captured.windows, groups: captured.groups, now, workspace: true });
  await store.putSession(session);
  await store.setMeta(ACTIVE_KEY, { id: session.id, windowIds: [...new Set(captured.tabIds.map((t) => t.windowId))] });
  return session;
}

export function setWorkspaceFlag(store, id, on, now = Date.now()) {
  return store.updateSession(id, (s) => {
    s.workspace = Boolean(on);
  }, now);
}

export async function switchWorkspace(store, api, targetId, { lazy = true, now = Date.now(), sleep } = {}) {
  const target = await store.getSession(targetId);
  if (!target || target.deletedAt != null || !target.workspace) throw new Error('That workspace no longer exists');
  const active = await getActiveWorkspace(store);

  // 1. Save the active workspace's windows that are still open, and check the save.
  let saved = null;
  let toClose = [];
  let leftOpen = false; // the active workspace's windows could not be found (for example after a browser restart)
  if (active && active.id !== targetId && (await store.getSession(active.id))?.deletedAt == null) {
    const open = new Set(await liveNormalWindowIds(api));
    const windowIds = (active.windowIds ?? []).filter((id) => open.has(id));
    leftOpen = windowIds.length === 0;
    if (windowIds.length) {
      const captured = await captureSome(api, windowIds);
      if (captured.windows.length) {
        const res = await replaceWithCaptured(store, active.id, captured, now);
        const back = await store.getSession(active.id);
        if (!res || !back || back.tabCount !== countTabs(captured.windows)) {
          throw new Error('The current workspace could not be saved, so nothing was closed or opened');
        }
        saved = { id: active.id, name: back.name, tabCount: back.tabCount };
        toClose = captured.tabIds.filter((t) => !t.pinned).map((t) => t.id);
      }
    }
  }

  // 2. Open the target workspace.
  const opened = await restoreSession(api, target, { lazy, target: 'new-window', ...(sleep ? { sleep } : {}) });
  if (!opened.tabs) throw new Error('The workspace could not be opened, so nothing was closed');
  await store.setMeta(ACTIVE_KEY, { id: targetId, windowIds: opened.windowIds });
  await store.markOpened(targetId, now);

  // 3. Only now close the old workspace's tabs.
  if (toClose.length) await api.tabs.remove(toClose);

  const activeName = active && active.id !== targetId ? (await store.getSession(active.id))?.name ?? null : null;
  return { opened, saved, closed: toClose.length, previousId: saved?.id ?? null, leftOpen: leftOpen ? activeName : null };
}
