import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './fake-chrome.js';
import { freshStore, session, tab } from './helpers.js';
import { makeSession, makeTab } from '../../src/lib/model.js';
import { restoreSession } from '../../src/lib/restore.js';
import { addPending, dropPendingTab, clearPending, readPending, recoverPending, MAX_AGE_MS } from '../../src/lib/pending.js';

const entry = (tabId, windowId, url, extra = {}) => ({ tabId, windowId, url, title: `T${tabId}`, pinned: false, ...extra });

test('restore reports the lazy placeholders it opened (and not the tabs loaded directly)', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const tabs = [makeTab({ url: 'https://a.com/', active: true }), makeTab({ url: 'https://b.com/' }), makeTab({ url: 'chrome://settings/' }), makeTab({ url: 'https://c.com/' })];
  const res = await restoreSession(api, makeSession({ name: 'S', windows: [{ tabs }] }), { sleep: async () => {} });
  assert.deepEqual(res.placeholders.map((p) => p.url).sort(), ['https://b.com/', 'https://c.com/']);
  assert.ok(res.placeholders.every((p) => Number.isInteger(p.tabId) && Number.isInteger(p.windowId)));
});

test('a non-lazy restore reports no placeholders', async () => {
  const api = fakeChrome({ windows: [{ id: 1, type: 'normal', tabs: [] }] });
  const res = await restoreSession(api, makeSession({ name: 'S', windows: [{ tabs: [makeTab({ url: 'https://a.com/' }), makeTab({ url: 'https://b.com/' })] }] }), { lazy: false, sleep: async () => {} });
  assert.equal(res.placeholders.length, 0);
});

test('add, drop and clear keep the list consistent', async () => {
  const store = await freshStore();
  await addPending(store, [entry(1, 10, 'https://a.com/'), entry(2, 10, 'https://b.com/')], 1000);
  await addPending(store, [entry(2, 10, 'https://b.com/'), entry(3, 10, 'https://c.com/')], 1000); // 2 is not duplicated
  assert.deepEqual((await readPending(store, 1000)).map((e) => e.tabId), [1, 2, 3]);
  assert.equal(await dropPendingTab(store, 2, 1000), true);
  assert.equal(await dropPendingTab(store, 99, 1000), false);
  assert.deepEqual((await readPending(store, 1000)).map((e) => e.tabId), [1, 3]);
  await clearPending(store);
  assert.deepEqual(await readPending(store, 1000), []);
});

test('entries older than a week are ignored', async () => {
  const store = await freshStore();
  await addPending(store, [entry(1, 10, 'https://old.com/')], 0);
  await addPending(store, [entry(2, 10, 'https://new.com/')], MAX_AGE_MS);
  assert.deepEqual((await readPending(store, MAX_AGE_MS + 5)).map((e) => e.tabId), [2]);
});

test('recovery reopens only the tabs that vanished, in their original window, as placeholders', async () => {
  const store = await freshStore();
  // Window 10 survived with tab 1 still open; tabs 2 and 3 were closed by the update.
  const api = fakeChrome({ windows: [{ id: 10, type: 'normal', incognito: false, tabs: [{ id: 1, url: 'chrome-extension://fake/pages/lazy.html?u=https%3A%2F%2Fa.com%2F&t=A' }] }] });
  await addPending(store, [entry(1, 10, 'https://a.com/'), entry(2, 10, 'https://b.com/'), entry(3, 10, 'https://c.com/', { pinned: true })], 5000);
  const r = await recoverPending(api, store, 6000);
  assert.equal(r.recovered, 2);
  assert.equal(r.skipped, 1);
  const created = api.calls.filter((c) => c.fn === 'tabs.create');
  assert.equal(created.length, 2);
  assert.ok(created.every((c) => c.windowId === 10 && c.active === false && c.url.includes('/pages/lazy.html')));
  assert.equal(created.find((c) => new URL(c.url).searchParams.get('u') === 'https://c.com/').pinned, true);
  assert.deepEqual(await readPending(store, 6000), [], 'the list is cleared afterwards');
});

test('recovery opens a new window when the original window is gone', async () => {
  const store = await freshStore();
  const api = fakeChrome({ windows: [{ id: 77, type: 'normal', incognito: false, tabs: [{ id: 5, url: 'https://other.com/' }] }] });
  await addPending(store, [entry(1, 10, 'https://a.com/'), entry(2, 10, 'https://b.com/')], 5000);
  const r = await recoverPending(api, store, 6000);
  assert.equal(r.recovered, 2);
  assert.equal(api.calls.filter((c) => c.fn === 'windows.create').length, 1);
  assert.equal(api.calls.filter((c) => c.fn === 'tabs.create').length, 1);
});

test('recovery never duplicates a tab whose address is already open (browser session restore)', async () => {
  const store = await freshStore();
  const api = fakeChrome({
    windows: [{ id: 20, type: 'normal', incognito: false, tabs: [{ id: 50, url: 'https://a.com/' }, { id: 51, url: 'chrome-extension://fake/pages/lazy.html?u=https%3A%2F%2Fb.com%2F&t=B' }] }],
  });
  await addPending(store, [entry(1, 10, 'https://a.com/'), entry(2, 10, 'https://b.com/'), entry(3, 10, 'https://c.com/')], 5000);
  const r = await recoverPending(api, store, 6000);
  assert.equal(r.recovered, 1, 'only c.com was missing');
  assert.equal(r.skipped, 2);
});

test('recovery with nothing pending does nothing', async () => {
  const store = await freshStore();
  const api = fakeChrome({ windows: [] });
  assert.deepEqual(await recoverPending(api, store), { recovered: 0, skipped: 0 });
  assert.equal(api.calls.length, 0);
});

test('helpers still import cleanly', () => {
  assert.ok(session && tab);
});
