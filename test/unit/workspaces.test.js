import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session } from './helpers.js';
import { fakeChrome } from './fake-chrome.js';
import { createWorkspace, switchWorkspace, getActiveWorkspace, setWorkspaceFlag } from '../../src/lib/workspaces.js';

const noSleep = async () => {};

function browser() {
  return fakeChrome({
    windows: [
      {
        id: 1,
        type: 'normal',
        incognito: false,
        tabs: [
          { id: 11, url: 'https://work.com/a', title: 'A' },
          { id: 12, url: 'https://work.com/b', title: 'B' },
          { id: 13, url: 'https://pinned.com', title: 'Mail', pinned: true },
          { id: 14, url: 'chrome://settings', title: 'Settings' },
          { id: 15, url: 'chrome-extension://fake/pages/manager.html', title: 'Tabmoor' },
        ],
      },
    ],
  });
}

test('createWorkspace saves the window as a workspace and makes it active', async () => {
  const store = await freshStore();
  const api = browser();
  const ws = await createWorkspace(store, api, { windowId: 1, name: 'Work' });
  assert.equal(ws.workspace, true);
  assert.equal(ws.name, 'Work');
  assert.equal(ws.tabCount, 4); // the manager page is not saved
  assert.deepEqual(await getActiveWorkspace(store), { id: ws.id, windowIds: [1] });
});

test('switching saves the current workspace, opens the target, then closes only saved, unpinned tabs', async () => {
  const store = await freshStore();
  const api = browser();
  const work = await createWorkspace(store, api, { windowId: 1, name: 'Work' });
  const personal = session('Personal', ['https://news.com', 'https://recipes.com'], { workspace: true });
  await store.putSession(personal);

  // The user opens another tab in the Work window before switching.
  await api.tabs.create({ windowId: 1, url: 'https://work.com/c' });

  const r = await switchWorkspace(store, api, personal.id, { sleep: noSleep });
  assert.equal(r.saved.id, work.id);
  assert.equal(r.saved.tabCount, 5);
  assert.equal(r.opened.tabs, 2);
  const removed = api.calls.filter((c) => c.fn === 'tabs.remove').flatMap((c) => c.ids);
  // a, b, the new c and the settings page (all saved); never the pinned tab or Tabmoor's own page.
  assert.equal(removed.length, 4);
  assert.ok(!removed.includes(13) && !removed.includes(15));
  const savedWork = await store.getSession(work.id);
  assert.ok(savedWork.windows[0].tabs.some((t) => t.url === 'https://work.com/c'));
  const active = await getActiveWorkspace(store);
  assert.equal(active.id, personal.id);
  assert.deepEqual(active.windowIds, r.opened.windowIds);

  // The order is: save, open, close.
  const firstCreate = api.calls.findIndex((c) => c.fn === 'windows.create');
  const firstRemove = api.calls.findIndex((c) => c.fn === 'tabs.remove');
  assert.ok(firstCreate < firstRemove);
});

test('switching back opens the first workspace again with what was saved', async () => {
  const store = await freshStore();
  const api = browser();
  const work = await createWorkspace(store, api, { windowId: 1, name: 'Work' });
  const personal = session('Personal', ['https://news.com'], { workspace: true });
  await store.putSession(personal);
  await switchWorkspace(store, api, personal.id, { sleep: noSleep });
  const back = await switchWorkspace(store, api, work.id, { sleep: noSleep });
  assert.equal(back.saved.id, personal.id);
  assert.equal(back.opened.tabs, 4);
  assert.equal((await getActiveWorkspace(store)).id, work.id);
});

test('if the target cannot be opened, nothing is closed', async () => {
  const store = await freshStore();
  const api = browser();
  await createWorkspace(store, api, { windowId: 1, name: 'Work' });
  const broken = session('Broken', ['https://x.com'], { workspace: true });
  await store.putSession(broken);
  api.windows.create = async () => { throw new Error('no windows today'); };
  await assert.rejects(() => switchWorkspace(store, api, broken.id, { sleep: noSleep }), /nothing was closed/);
  assert.equal(api.calls.filter((c) => c.fn === 'tabs.remove').length, 0);
});

test('with no active workspace, switching just opens the target and closes nothing', async () => {
  const store = await freshStore();
  const api = browser();
  const ws = session('Solo', ['https://a.com'], { workspace: true });
  await store.putSession(ws);
  const r = await switchWorkspace(store, api, ws.id, { sleep: noSleep });
  assert.equal(r.saved, null);
  assert.equal(r.closed, 0);
});

test('only workspaces can be switched to; a session can be turned into one', async () => {
  const store = await freshStore();
  const api = browser();
  const s = session('Plain', ['https://a.com']);
  await store.putSession(s);
  await assert.rejects(() => switchWorkspace(store, api, s.id, { sleep: noSleep }), /no longer exists/);
  await setWorkspaceFlag(store, s.id, true);
  assert.equal((await switchWorkspace(store, api, s.id, { sleep: noSleep })).opened.tabs, 1);
});
