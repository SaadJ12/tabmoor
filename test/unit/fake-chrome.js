// A small in-memory stand-in for the parts of the chrome.* API the extension uses.
export function fakeChrome({ windows = [], groups = [] } = {}) {
  let nextTabId = 1000;
  let nextWindowId = 500;
  let nextGroupId = 900;
  const calls = [];
  const state = {
    windows: windows.map((w) => ({ ...w, tabs: (w.tabs ?? []).map((t, i) => ({ index: i, windowId: w.id, groupId: -1, ...t })) })),
    groups: [...groups],
  };
  const findWindow = (id) => state.windows.find((w) => w.id === id);

  const api = {
    calls,
    state,
    runtime: { getURL: (p) => `chrome-extension://fake/${p}` },
    windows: {
      async getAll() {
        return state.windows;
      },
      async get(id) {
        return findWindow(id);
      },
      async getCurrent() {
        return state.windows[0] ?? { id: 1, type: 'normal', tabs: [] };
      },
      async getLastFocused() {
        return state.windows[0] ?? { id: 1, type: 'normal', tabs: [] };
      },
      async create({ url, focused }) {
        calls.push({ fn: 'windows.create', url, focused });
        const id = nextWindowId++;
        const tab = { id: nextTabId++, index: 0, windowId: id, url, groupId: -1, pinned: false };
        const win = { id, type: 'normal', incognito: false, tabs: [tab] };
        state.windows.push(win);
        return win;
      },
    },
    tabs: {
      async create(props) {
        calls.push({ fn: 'tabs.create', ...props });
        if (props.url?.startsWith('file:') && api.failFileUrls) throw new Error('Cannot open file URL');
        const win = findWindow(props.windowId) ?? state.windows[0];
        const tab = { id: nextTabId++, windowId: win.id, url: props.url, pinned: Boolean(props.pinned), active: Boolean(props.active), groupId: -1 };
        const at = props.index == null ? win.tabs.length : Math.min(props.index, win.tabs.length);
        win.tabs.splice(at, 0, tab);
        win.tabs.forEach((t, i) => (t.index = i));
        return tab;
      },
      async update(id, props) {
        calls.push({ fn: 'tabs.update', id, ...props });
        for (const w of state.windows) {
          const t = w.tabs.find((x) => x.id === id);
          if (t) Object.assign(t, props);
        }
      },
      async remove(ids) {
        calls.push({ fn: 'tabs.remove', ids });
        for (const w of state.windows) w.tabs = w.tabs.filter((t) => ![].concat(ids).includes(t.id));
      },
      async group({ tabIds, createProperties }) {
        calls.push({ fn: 'tabs.group', tabIds, createProperties });
        const id = nextGroupId++;
        for (const w of state.windows) for (const t of w.tabs) if (tabIds.includes(t.id)) t.groupId = id;
        state.groups.push({ id, windowId: createProperties?.windowId, title: '', color: 'grey', collapsed: false });
        return id;
      },
    },
    tabGroups: {
      async query() {
        return state.groups;
      },
      async update(id, props) {
        calls.push({ fn: 'tabGroups.update', id, ...props });
        Object.assign(state.groups.find((g) => g.id === id) ?? {}, props);
      },
    },
  };
  return api;
}
