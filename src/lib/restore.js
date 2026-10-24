// Restores a saved session without overwhelming the browser.
//
// Opening hundreds of tabs at once is what makes Chrome crash or hang, so tabs are created in
// small batches with a short pause, and (by default) as lightweight placeholder pages that load
// the real address only when the tab is first shown. The active tab loads immediately.
import { needsDirectOpen } from './model.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function lazyUrl(api, tab) {
  const q = new URLSearchParams({ u: tab.url, t: tab.title ?? '' });
  return `${api.runtime.getURL('pages/lazy.html')}?${q}`;
}

// selection: optional Set of tab ids to restore (everything when omitted).
export async function restoreSession(
  api,
  session,
  {
    lazy = true,
    target = 'new-window', // 'new-window' | 'current-window'
    windowId,
    selection = null,
    batchSize = 8,
    delayMs = 150,
    sleep = defaultSleep,
    onProgress = () => {},
  } = {},
) {
  const groupsById = new Map(session.groups.map((g) => [g.id, g]));
  const plan = session.windows
    .map((w) => ({ tabs: w.tabs.filter((t) => !selection || selection.has(t.id)) }))
    .filter((w) => w.tabs.length);
  const total = plan.reduce((n, w) => n + w.tabs.length, 0);
  const result = { windows: 0, windowIds: [], tabs: 0, failures: [], placeholders: [] }; // placeholders: lazy tabs opened
  let done = 0;
  let sinceBreak = 0;

  async function pace() {
    done += 1;
    sinceBreak += 1;
    onProgress({ done, total });
    if (sinceBreak >= batchSize) {
      sinceBreak = 0;
      await sleep(delayMs);
    }
  }

  for (const w of plan) {
    const activeIdx = Math.max(0, w.tabs.findIndex((t) => t.active));
    const first = w.tabs[activeIdx];
    let winId = windowId;
    const created = new Map(); // saved tab id -> chrome tab id

    try {
      if (target === 'new-window') {
        const win = await api.windows.create({ url: first.url, focused: true });
        winId = win.id;
        result.windows += 1;
        result.windowIds.push(win.id);
        const firstTab = win.tabs?.[0];
        if (firstTab) created.set(first.id, firstTab.id);
        if (first.pinned && firstTab) await api.tabs.update(firstTab.id, { pinned: true });
      } else if (winId == null) {
        winId = (await api.windows.getCurrent()).id;
      }
    } catch (err) {
      result.failures.push({ url: first.url, error: String(err?.message ?? err) });
      continue;
    }
    if (created.has(first.id)) {
      result.tabs += 1;
      await pace();
    }

    for (let i = 0; i < w.tabs.length; i++) {
      const t = w.tabs[i];
      if (created.has(t.id)) continue;
      const loadNow = needsDirectOpen(t.url) || !lazy || (target === 'current-window' && t.active);
      const props = {
        windowId: winId,
        url: loadNow ? t.url : lazyUrl(api, t),
        active: false,
        pinned: t.pinned,
      };
      if (target === 'new-window') props.index = i;
      try {
        const made = await api.tabs.create(props);
        created.set(t.id, made.id);
        result.tabs += 1;
        if (!loadNow) result.placeholders.push({ tabId: made.id, windowId: winId, url: t.url, title: t.title ?? '', pinned: t.pinned });
      } catch (err) {
        result.failures.push({ url: t.url, error: String(err?.message ?? err) });
      }
      await pace();
    }

    // Re-create tab groups. Pinned tabs cannot belong to a group.
    const byGroup = new Map();
    for (const t of w.tabs) {
      if (!t.groupId || t.pinned || !created.has(t.id) || !groupsById.has(t.groupId)) continue;
      if (!byGroup.has(t.groupId)) byGroup.set(t.groupId, []);
      byGroup.get(t.groupId).push(created.get(t.id));
    }
    for (const [gid, tabIds] of byGroup) {
      try {
        const g = groupsById.get(gid);
        const chromeGroupId = await api.tabs.group({ tabIds, createProperties: { windowId: winId } });
        await api.tabGroups.update(chromeGroupId, { title: g.title, color: g.color, collapsed: g.collapsed });
      } catch (err) {
        result.failures.push({ url: `(group ${groupsById.get(gid).title})`, error: String(err?.message ?? err) });
      }
    }
  }
  return result;
}
