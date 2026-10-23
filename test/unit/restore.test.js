import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './fake-chrome.js';
import { makeSession, makeTab } from '../../src/lib/model.js';
import { restoreSession, lazyUrl } from '../../src/lib/restore.js';

function manyTabs(n) {
  return Array.from({ length: n }, (_, i) => makeTab({ url: `https://site${i}.com/page`, title: `Site ${i}` }));
}

test('restores in a new window, in order, with lazy placeholders except the active tab', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const tabs = manyTabs(5);
  tabs[2].active = true;
  const session = makeSession({ name: 'S', windows: [{ tabs }] });
  const res = await restoreSession(api, session, { sleep: async () => {} });
  assert.equal(res.windows, 1);
  assert.equal(res.tabs, 5);
  assert.equal(res.failures.length, 0);

  const win = api.state.windows.at(-1);
  assert.equal(win.tabs.length, 5);
  // Order is preserved even though the active tab (index 2) was created first.
  const real = (u) => (u.includes('lazy.html') ? new URL(u).searchParams.get('u') : u);
  assert.deepEqual(win.tabs.map((t) => real(t.url)), tabs.map((t) => t.url));
  assert.equal(win.tabs[2].url, tabs[2].url, 'active tab loads directly');
  assert.ok(win.tabs[0].url.includes('/pages/lazy.html'), 'other tabs are placeholders');
});

test('non-lazy restore loads every tab directly', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const session = makeSession({ name: 'S', windows: [{ tabs: manyTabs(3) }] });
  await restoreSession(api, session, { lazy: false, sleep: async () => {} });
  assert.ok(api.state.windows.at(-1).tabs.every((t) => !t.url.includes('lazy.html')));
});

test('opens non-web addresses directly even in lazy mode', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const tabs = [makeTab({ url: 'https://a.com/', active: true }), makeTab({ url: 'chrome://settings/' })];
  await restoreSession(api, makeSession({ name: 'S', windows: [{ tabs }] }), { sleep: async () => {} });
  assert.equal(api.state.windows.at(-1).tabs[1].url, 'chrome://settings/');
});

test('throttles large sessions: pauses after every batch', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const session = makeSession({ name: 'Big', windows: [{ tabs: manyTabs(50) }] });
  const sleeps = [];
  const progress = [];
  await restoreSession(api, session, {
    batchSize: 10,
    delayMs: 200,
    sleep: async (ms) => sleeps.push(ms),
    onProgress: (p) => progress.push(p.done),
  });
  assert.equal(api.state.windows.at(-1).tabs.length, 50);
  assert.equal(sleeps.length, 5);
  assert.ok(sleeps.every((ms) => ms === 200));
  assert.equal(progress.at(-1), 50);
});

test('recreates tab groups and skips pinned tabs when grouping', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const tabs = manyTabs(4);
  tabs[0].pinned = true;
  tabs[0].groupId = 'g1';
  tabs[1].groupId = 'g1';
  tabs[2].groupId = 'g1';
  const session = makeSession({
    name: 'G',
    windows: [{ tabs }],
    groups: [{ id: 'g1', title: 'Docs', color: 'blue', collapsed: true }],
  });
  await restoreSession(api, session, { sleep: async () => {} });
  const groupCall = api.calls.find((c) => c.fn === 'tabs.group');
  assert.equal(groupCall.tabIds.length, 2, 'pinned tab is not grouped');
  const upd = api.calls.find((c) => c.fn === 'tabGroups.update');
  assert.equal(upd.title, 'Docs');
  assert.equal(upd.color, 'blue');
  assert.equal(upd.collapsed, true);
  assert.equal(api.state.windows.at(-1).tabs[0].pinned, true);
});

test('a tab that fails to open is reported and does not stop the rest', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  api.failFileUrls = true;
  const tabs = [makeTab({ url: 'https://a.com/', active: true }), makeTab({ url: 'file:///c:/x.txt' }), makeTab({ url: 'https://b.com/' })];
  const res = await restoreSession(api, makeSession({ name: 'F', windows: [{ tabs }] }), { sleep: async () => {} });
  assert.equal(res.failures.length, 1);
  assert.match(res.failures[0].url, /^file:/);
  assert.equal(res.tabs, 2);
});

test('restores only selected tabs into the current window', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [{ id: 1, url: 'https://existing.com/' }] }] });
  const tabs = manyTabs(4);
  const session = makeSession({ name: 'Sel', windows: [{ tabs }] });
  const res = await restoreSession(api, session, {
    target: 'current-window',
    windowId: 1,
    selection: new Set([tabs[1].id, tabs[3].id]),
    lazy: false,
    sleep: async () => {},
  });
  assert.equal(res.windows, 0);
  assert.equal(res.tabs, 2);
  assert.deepEqual(api.state.windows[0].tabs.map((t) => t.url), ['https://existing.com/', tabs[1].url, tabs[3].url]);
});

test('lazyUrl encodes the address and title', () => {
  const api = fakeChrome();
  const url = lazyUrl(api, { url: 'https://x.com/?a=1&b=2', title: 'A & B' });
  const u = new URL(url);
  assert.equal(u.searchParams.get('u'), 'https://x.com/?a=1&b=2');
  assert.equal(u.searchParams.get('t'), 'A & B');
});
