import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './fake-chrome.js';
import { freshStore } from './helpers.js';
import { captureWindows, saveOpenTabs } from '../../src/lib/capture.js';
import { runAutosave, runScheduledBackup } from '../../src/lib/autosave.js';

function sampleBrowser() {
  return fakeChrome({
    groups: [{ id: 7, windowId: 1, title: 'Docs', color: 'blue', collapsed: true }],
    windows: [
      {
        id: 1,
        type: 'normal',
        incognito: false,
        tabs: [
          { id: 11, url: 'https://a.com/', title: 'A', pinned: true },
          { id: 12, url: 'https://b.com/', title: 'B', active: true, groupId: 7 },
          { id: 13, url: 'https://c.com/', title: 'C', groupId: 7 },
          { id: 14, url: 'chrome://newtab/', title: 'New Tab' },
          { id: 15, url: 'chrome-extension://fake/pages/manager.html', title: 'Manager' },
          { id: 16, url: 'chrome-extension://fake/pages/lazy.html?u=https%3A%2F%2Fd.com%2F&t=D', title: 'D' },
        ],
      },
      { id: 2, type: 'normal', incognito: true, tabs: [{ id: 21, url: 'https://secret.com/', title: 'Secret' }] },
      { id: 3, type: 'popup', incognito: false, tabs: [{ id: 31, url: 'https://popup.com/', title: 'Popup' }] },
    ],
  });
}

test('captureWindows reads tabs, groups and pinned state; skips junk, incognito and popups', async () => {
  const api = sampleBrowser();
  const { windows, groups, tabIds } = await captureWindows(api, { scope: 'all' });
  assert.equal(windows.length, 1);
  assert.deepEqual(
    windows[0].tabs.map((t) => t.url),
    ['https://a.com/', 'https://b.com/', 'https://c.com/', 'https://d.com/'],
  );
  assert.equal(windows[0].tabs[0].pinned, true);
  assert.equal(windows[0].tabs[1].active, true);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, 'Docs');
  assert.equal(groups[0].collapsed, true);
  assert.equal(windows[0].tabs[1].groupId, groups[0].id);
  assert.equal(windows[0].tabs[3].groupId, null);
  assert.equal(tabIds.length, 4);
});

test('saveOpenTabs stores a session and returns null when nothing is savable', async () => {
  const store = await freshStore();
  const api = sampleBrowser();
  const saved = await saveOpenTabs(store, api, { scope: 'window', windowId: 1, name: 'Work' });
  assert.equal(saved.name, 'Work');
  assert.equal(saved.tabCount, 4);
  assert.equal((await store.listSessions()).length, 1);

  const emptyApi = fakeChrome({ windows: [{ id: 1, type: 'normal', incognito: false, tabs: [{ id: 1, url: 'chrome://newtab/' }] }] });
  assert.equal(await saveOpenTabs(store, emptyApi, { scope: 'all' }), null);
});

test('save and close keeps pinned tabs, opens a manager tab, and closes the rest', async () => {
  const store = await freshStore();
  const api = sampleBrowser();
  await saveOpenTabs(store, api, { scope: 'window', windowId: 1, closeAfter: true });
  const remaining = api.state.windows[0].tabs.map((t) => t.id);
  assert.ok(remaining.includes(11), 'pinned tab stays open');
  assert.ok(!remaining.includes(12) && !remaining.includes(13), 'saved tabs are closed');
  assert.ok(api.state.windows[0].tabs.some((t) => t.url.endsWith('pages/manager.html') && t.active), 'a manager tab keeps the window open');
});

test('autosave only writes when something changed, and trims old auto-saves', async () => {
  const store = await freshStore();
  const api = sampleBrowser();
  assert.equal((await runAutosave(store, api, { now: 1000, keep: 2 })).saved, true);
  assert.equal((await runAutosave(store, api, { now: 2000, keep: 2 })).reason, 'unchanged');

  for (let i = 0; i < 3; i++) {
    api.state.windows[0].tabs.push({ id: 5000 + i, index: 9 + i, windowId: 1, url: `https://new${i}.com/`, title: `N${i}`, groupId: -1 });
    await runAutosave(store, api, { now: 3000 + i, keep: 2 });
  }
  const autos = await store.listSessions({ source: 'auto' });
  assert.equal(autos.length, 2);
});

test('scheduled backup runs when due and not before', async () => {
  const store = await freshStore();
  const api = sampleBrowser();
  await runAutosave(store, api, { now: 1000 });
  assert.equal((await runScheduledBackup(store, { now: 1000, intervalHours: 6 })).created, true);
  assert.equal((await runScheduledBackup(store, { now: 2000, intervalHours: 6 })).reason, 'not-due');
});
