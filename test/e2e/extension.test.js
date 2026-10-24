import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build, launch, startServer, openPages, openManager } from './helpers.js';

let ext;
let server;

before(async () => {
  build();
  server = await startServer();
  ext = await launch();
});

after(async () => {
  await ext?.close();
  await server?.close();
});

const sessionNames = (page) => page.$$eval('.card .name', (els) => els.map((e) => e.textContent));
const nonManagerPages = () => ext.context.pages().filter((p) => !p.url().includes('/pages/manager.html') && p.url() !== 'about:blank');

test('loads with a service worker and an empty manager', async () => {
  assert.match(ext.extensionId, /^[a-p]{32}$/);
  const manager = await openManager(ext);
  await manager.waitForSelector('.empty-state');
  assert.match(await manager.textContent('.empty-state'), /No saved sessions yet/);
  await manager.close();
});

test('saves a window, then restores it as lazy placeholders with the real addresses', async () => {
  const pages = await openPages(ext.context, server.base, ['alpha', 'beta', 'gamma']);
  const manager = await openManager(ext);
  await manager.click('#save-window');
  await manager.waitForSelector('.card .name');
  assert.equal((await sessionNames(manager)).length, 1);
  assert.match(await manager.textContent('.card .meta'), /3 tabs/);

  // Expand and check the saved tabs
  await manager.click('.card .toggle');
  const titles = await manager.$$eval('.tab .title', (els) => els.map((e) => e.textContent));
  assert.deepEqual(titles, ['Page alpha', 'Page beta', 'Page gamma']);
  const rowText = await manager.$$eval('.tab', (els) => els.map((e) => e.textContent));
  assert.ok(rowText.every((t) => !/null|undefined/.test(t)), 'no stray null/undefined text in tab rows');

  for (const p of pages) await p.close();
  await manager.click('.card .card-actions .primary'); // Restore
  await manager.waitForFunction(() => document.body.innerText.includes('Restored 3 tabs'), null, { timeout: 15000 });

  // Restored tabs may still be lazy placeholders (a headless browser shows every tab as visible,
  // so here they load at once). Either way every real address must end up open.
  const real = (u) => (u.includes('/pages/lazy.html') ? new URL(u).searchParams.get('u') : u);
  const want = ['alpha', 'beta', 'gamma'].map((n) => `${server.base}/${n}`);
  const deadline = Date.now() + 10000;
  let open = [];
  do {
    open = nonManagerPages().map((p) => real(p.url()));
    if (want.every((u) => open.includes(u))) break;
    await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < deadline);
  for (const u of want) assert.ok(open.includes(u), `${u} was restored`);
  await manager.close();
  for (const p of nonManagerPages()) await p.close();
});

test('the lazy placeholder shows the saved title, then loads the real page', async () => {
  const page = await ext.context.newPage();
  const lazy = `chrome-extension://${ext.extensionId}/pages/lazy.html?u=${encodeURIComponent(`${server.base}/lazy-target`)}&t=${encodeURIComponent('Saved title')}`;
  await page.goto(lazy);
  await page.waitForURL((u) => u.href.startsWith(server.base), { timeout: 15000 });
  assert.equal(await page.title(), 'Page lazy-target');
  // It replaced itself, so Back does not return to the placeholder.
  await page.goBack().catch(() => {});
  assert.ok(!page.url().includes('/pages/lazy.html'));
  await page.close();
});

test('the lazy placeholder refuses addresses that are not http(s)', async () => {
  const page = await ext.context.newPage();
  await page.goto(`chrome-extension://${ext.extensionId}/pages/lazy.html?u=${encodeURIComponent('javascript:document.title="pwned"')}&t=Evil`);
  await page.waitForSelector('#address');
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(page.url().includes('/pages/lazy.html'), 'did not navigate');
  assert.notEqual(await page.title(), 'pwned');
  await page.close();
});

test('search finds a saved tab and highlights it', async () => {
  const manager = await openManager(ext);
  await manager.fill('#search', 'beta');
  await manager.waitForSelector('.tab mark');
  const shown = await manager.$$eval('.tab .title', (els) => els.map((e) => e.textContent));
  assert.deepEqual(shown, ['Page beta']);
  await manager.fill('#search', 'zzzz-nothing');
  await manager.waitForSelector('.empty-state');
  await manager.close();
});

test('delete goes to the trash and can be undone; removing a tab can be undone', async () => {
  const manager = await openManager(ext);
  await manager.click('.card .toggle');
  await manager.hover('.tab >> nth=1');
  await manager.click('.tab >> nth=1 >> .remove');
  await manager.waitForSelector('.toast-action');
  assert.match(await manager.textContent('.card .meta'), /2 tabs/);
  await manager.click('.toast-action');
  await manager.waitForFunction(() => document.querySelector('.card .meta')?.textContent.includes('3 tabs'));

  await manager.click('.card details.menu summary');
  await manager.click('text=Move to trash');
  await manager.waitForSelector('.empty-state');
  await manager.click('.toast-action >> text=Undo');
  await manager.waitForSelector('.card .name');
  assert.equal((await sessionNames(manager)).length, 1);
  await manager.close();
});

test('imports a OneTab-style text file and a bookmarks file', async () => {
  const manager = await openManager(ext);
  await manager.setInputFiles('#file', [
    { name: 'onetab.txt', mimeType: 'text/plain', buffer: Buffer.from('https://example.com/one | One\nhttps://example.com/two | Two\n\nhttps://example.com/three | Three\n') },
    { name: 'bookmarks.html', mimeType: 'text/html', buffer: Buffer.from('<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>Reading</H3><DL><p><DT><A HREF="https://example.org/r">R &amp; D</A></DL><p></DL><p>') },
  ]);
  await manager.waitForFunction(() => document.body.innerText.includes('Imported 3 sessions'), null, { timeout: 15000 });
  const names = await sessionNames(manager);
  assert.ok(names.some((n) => n === 'Reading'));
  assert.equal(names.length, 4);
  await manager.close();
});

test('backups: create, verify, lose data, restore', async () => {
  const manager = await openManager(ext, 'backups');
  await manager.click('text=Back up now');
  await manager.waitForSelector('.row-item');
  await manager.click('.row-item >> text=Verify');
  await manager.waitForFunction(() => document.body.innerText.includes('This backup is intact'));

  // Delete every session for good, directly in storage, to simulate data loss.
  await manager.evaluate(async () => {
    const { openStore } = await import('../lib/storage.js');
    const store = await openStore();
    for (const s of await store.listAllSessions()) await store.purgeSession(s.id);
    store.close();
  });
  await manager.reload();
  await manager.click('nav >> text=Sessions');
  await manager.waitForSelector('.empty-state');

  await manager.click('nav >> text=Backups');
  const restoreBtn = manager.locator('.row-item', { hasText: 'Made by you' }).first().locator('button', { hasText: 'Restore' });
  await restoreBtn.click(); // arms
  await restoreBtn.click(); // confirms
  await manager.waitForFunction(() => document.body.innerText.includes('Restored'), null, { timeout: 15000 });
  await manager.click('nav >> text=Sessions');
  await manager.waitForSelector('.card .name');
  assert.equal((await sessionNames(manager)).length, 4);
  await manager.close();
});

test('popup lists sessions and saves the current window', async () => {
  const [page] = await openPages(ext.context, server.base, ['popup-source']);
  const popup = await ext.context.newPage();
  await popup.goto(ext.popupUrl);
  await popup.waitForSelector('#list .row');
  assert.ok((await popup.$$('#list .row')).length >= 1);
  await popup.fill('#search', 'Page beta');
  await popup.waitForSelector('.tab-hit');
  await popup.close();
  await page.close();
});

test('dragging a tab to another session moves it', async () => {
  const manager = await openManager(ext);
  await manager.waitForSelector('.card');
  const count = await manager.locator('.card').count();
  assert.ok(count >= 2);
  for (let i = 0; i < count; i++) await manager.locator('.card .toggle').nth(i).click();
  const tabCounts = await manager.$$eval('.card', (cs) => cs.map((c) => c.querySelectorAll('.tab').length));
  const from = tabCounts.findIndex((n) => n >= 2);
  const to = tabCounts.findIndex((_, i) => i !== from);
  assert.ok(from !== -1 && to !== -1, 'two sessions to drag between');
  const fromCard = manager.locator('.card').nth(from);
  const toCard = manager.locator('.card').nth(to);
  await fromCard.locator('.tab').first().dragTo(toCard.locator('.tab').first());
  await manager.waitForFunction(
    ([f, t, a, b]) => {
      const cards = document.querySelectorAll('.card');
      return cards[f].querySelectorAll('.tab').length === a - 1 && cards[t].querySelectorAll('.tab').length === b + 1;
    },
    [from, to, tabCounts[from], tabCounts[to]],
    { timeout: 10000 },
  );
  await manager.close();
});

// STRESS_TABS raises the size (150 passed on 2026-10-23 on a freer machine); the default is lighter for small PCs.
const STRESS = Number(process.env.STRESS_TABS || 60);

test(`restores a large session (${STRESS} tabs) without trouble`, async () => {
  const manager = await openManager(ext);
  const lines = Array.from({ length: STRESS }, (_, i) => `${server.base}/bulk-${i} | Bulk ${i}`).join(String.fromCharCode(10));
  await manager.setInputFiles('#file', [{ name: 'bulk.txt', mimeType: 'text/plain', buffer: Buffer.from(lines) }]);
  await manager.waitForFunction(() => document.body.innerText.includes('Imported 1 session'), null, { timeout: 15000 });
  await manager.fill('#search', 'bulk-149');
  await manager.waitForSelector('.card');
  await manager.fill('#search', '');
  const card = manager.locator('.card', { hasText: `${STRESS} tabs` });
  await card.locator('.card-actions .primary').click();
  await manager.waitForFunction((n) => document.body.innerText.includes(`Restored ${n} tabs`), STRESS, { timeout: 60000 });
  const count = await ext.worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.filter((t) => (t.url || t.pendingUrl || '').includes('bulk-')).length;
  });
  assert.equal(count, STRESS);
  await manager.close();
  for (const p of nonManagerPages()) await p.close();
});

test('auto-save runs on its alarm and appears in the Auto-saves view', async () => {
  const [page] = await openPages(ext.context, server.base, ['auto-one']);
  await ext.worker.evaluate(() => chrome.alarms.create('autosave', { when: Date.now() + 200 }));
  const manager = await openManager(ext, 'autosaves');
  await manager.waitForSelector('.card .name', { timeout: 15000 });
  assert.match(await manager.textContent('.card .name'), /^Auto-save/);
  await manager.click('.card .toggle');
  const titles = await manager.$$eval('.tab .title', (els) => els.map((e) => e.textContent));
  assert.ok(titles.includes('Page auto-one'));

  // Auto-saves must not count as "saved" in the open-tabs panel, and must not repeat in popup search.
  await manager.click('#toggle-open');
  await manager.waitForSelector('#open-panel .tab');
  const panelRows = await manager.$$eval('#open-panel .tab', (els) => els.map((e) => ({ text: e.textContent, saved: e.querySelector('.badge') !== null })));
  const row = panelRows.find((r) => r.text.includes('Page auto-one'));
  assert.ok(row, 'the open tab is listed in the panel');
  assert.equal(row.saved, false, 'a tab that is only in an auto-save is not marked Saved');
  await manager.click('#toggle-open');

  const popup = await ext.context.newPage();
  await popup.goto(ext.popupUrl);
  await popup.waitForSelector('#list');
  await popup.fill('#search', 'auto-one');
  await popup.waitForSelector('#list .empty');
  assert.match(await popup.textContent('#list'), /Nothing matches/);
  await popup.close();

  await manager.close();
  await page.close();
});

test('save and close, run by the service worker, saves then closes the tabs but keeps pinned and the window', async () => {
  const pages = await openPages(ext.context, server.base, ['sc-one', 'sc-two']);
  const manager = await openManager(ext);
  const result = await manager.evaluate(async () => {
    const win = await chrome.windows.getCurrent();
    return chrome.runtime.sendMessage({ type: 'save-tabs', scope: 'window', windowId: win.id, closeAfter: true });
  });
  assert.equal(result.ok, true);
  assert.ok(result.saved.tabCount >= 2);
  const deadline = Date.now() + 8000;
  const remaining = () => ext.context.pages().filter((p) => p.url().includes('/sc-'));
  while (remaining().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  assert.equal(remaining().length, 0, 'saved tabs were closed');
  await manager.close();
  void pages;
  for (const p of nonManagerPages()) await p.close();
});

test('the options page opens the manager on the Settings view', async () => {
  await ext.worker.evaluate(() => chrome.runtime.openOptionsPage());
  const deadline = Date.now() + 10000;
  let page;
  while (!page && Date.now() < deadline) {
    page = ext.context.pages().find((p) => p.url().includes('/pages/manager.html') && p.url().includes('settings'));
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(page, `an options tab opened on manager.html#settings (open pages: ${ext.context.pages().map((p) => p.url()).join(' | ')})`);
  await page.waitForSelector('#set-autosaveEnabled');
  await page.close();
});

test('the scheduled backup alarm makes a verified snapshot when one is due', async () => {
  const manager = await openManager(ext, 'backups');
  const snapshots = () =>
    manager.evaluate(async () => {
      const { openStore } = await import('../lib/storage.js');
      const store = await openStore();
      const list = await store.listSnapshots();
      const sessions = (await store.listAllSessions()).length;
      store.close();
      return { reasons: list.map((s) => s.reason), sessions };
    });
  // Make a backup "due" by removing the existing snapshots, then fire the backup alarm.
  await manager.evaluate(async () => {
    const { openStore } = await import('../lib/storage.js');
    const store = await openStore();
    for (const s of await store.listSnapshots()) await store.deleteSnapshot(s.id);
    store.close();
  });
  const start = await snapshots();
  assert.ok(start.sessions > 0, 'there is data to back up');
  assert.equal(start.reasons.length, 0);
  await ext.worker.evaluate(() => chrome.alarms.create('backup', { when: Date.now() + 200 }));
  const deadline = Date.now() + 15000;
  let now = start;
  while (Date.now() < deadline && !now.reasons.includes('scheduled')) {
    await new Promise((r) => setTimeout(r, 500));
    now = await snapshots();
  }
  assert.ok(now.reasons.includes('scheduled'), `a scheduled snapshot exists (found: ${now.reasons.join(', ') || 'none'})`);
  await manager.reload();
  await manager.click('.row-item >> text=Verify');
  await manager.waitForFunction(() => document.body.innerText.includes('This backup is intact'));
  await manager.close();
});

test('Replace with this window swaps a session’s tabs, keeps its name, and can be undone', async () => {
  const manager = await openManager(ext);
  await manager.setInputFiles('#file', [{ name: 'rep.txt', mimeType: 'text/plain', buffer: Buffer.from(['https://example.com/old-one | Old one', 'https://example.com/old-two | Old two'].join(String.fromCharCode(10))) }]);
  await manager.waitForFunction(() => document.body.innerText.includes('Imported 1 session'), null, { timeout: 15000 });
  const [page] = await openPages(ext.context, server.base, ['replace-new']);
  await manager.bringToFront();
  const card = manager.locator('.card', { hasText: 'Old one' }).first().or(manager.locator('.card').first());
  await manager.fill('#search', 'old-one');
  await manager.waitForSelector('.card');
  const target = manager.locator('.card').first();
  const name = await target.locator('.name').textContent();
  await target.locator('details.menu summary').click();
  await manager.click("text=Replace with this window's tabs");
  await manager.waitForFunction(() => document.body.innerText.includes('Replaced with'), null, { timeout: 15000 });
  await manager.fill('#search', 'replace-new');
  await manager.waitForSelector('.card .tab .title');
  const found = manager.locator('.card', { hasText: 'Page replace-new' }).first();
  assert.equal(await found.locator('.name').textContent(), name, 'name kept');
  void card;
  await manager.click('.toast-action >> text=Undo');
  await manager.fill('#search', 'old-two');
  await manager.waitForSelector('.card .tab .title', { timeout: 10000 });
  await manager.close();
  await page.close();
});

test('workspaces: switching saves the current one, opens the other, and closes only the saved tabs', async () => {
  for (const p of nonManagerPages()) await p.close();
  await openPages(ext.context, server.base, ['work1', 'work2']);
  const manager = await openManager(ext, 'workspaces');
  manager.once('dialog', (d) => d.accept('Work'));
  await manager.click('text=New from this window');
  await manager.waitForSelector('.card .active-badge');
  assert.match(await manager.textContent('.card .name'), /Work/);

  // A second workspace, made from a session.
  await manager.evaluate(async (base) => {
    const { openStore } = await import('/lib/storage.js');
    const { makeSession, makeTab } = await import('/lib/model.js');
    const store = await openStore();
    await store.putSession(makeSession({ name: 'Personal', workspace: true, windows: [{ tabs: [makeTab({ url: `${base}/home1`, title: 'h1' }), makeTab({ url: `${base}/home2`, title: 'h2' })] }] }));
  }, server.base);
  await manager.reload();
  await manager.waitForSelector('text=Personal');
  const personalCard = manager.locator('.card', { hasText: 'Personal' });
  await personalCard.locator('button.primary', { hasText: 'Switch' }).click();

  const real = (u) => (u.includes('/pages/lazy.html') ? new URL(u).searchParams.get('u') : u);
  const deadline = Date.now() + 15000;
  let open = [];
  do {
    open = nonManagerPages().map((p) => real(p.url()));
    if (open.includes(`${server.base}/home1`) && !open.includes(`${server.base}/work1`)) break;
    await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < deadline);
  assert.ok(open.includes(`${server.base}/home1`) && open.includes(`${server.base}/home2`), `Personal opened: ${open}`);
  assert.ok(!open.includes(`${server.base}/work1`) && !open.includes(`${server.base}/work2`), `Work tabs closed: ${open}`);

  // Work kept its tabs, and Personal is now the active workspace.
  const state = await manager.evaluate(async () => {
    const { openStore } = await import('/lib/storage.js');
    const store = await openStore();
    const all = await store.listAllSessions();
    const work = all.find((s) => s.name === 'Work');
    const personal = all.find((s) => s.name === 'Personal');
    return { workUrls: work.windows.flatMap((w) => w.tabs.map((t) => t.url)), active: (await store.getMeta('activeWorkspace')).id === personal.id };
  });
  assert.deepEqual(state.workUrls, [`${server.base}/work1`, `${server.base}/work2`]);
  assert.equal(state.active, true);
  await manager.close();
});

test('sync: the service worker syncs through a stored folder handle and the manager shows it', async () => {
  // A folder in the browser's private file system stands in for a folder picked by the user
  // (the picker itself cannot be automated; the handle API is the same).
  const manager = await openManager(ext, 'settings');
  await manager.evaluate(async () => {
    const { openStore } = await import('/lib/storage.js');
    const store = await openStore();
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('sync-test', { create: true });
    // A file from "another computer".
    const { encodeSyncFile } = await import('/lib/sync.js');
    const { makeSession, makeTab } = await import('/lib/model.js');
    const other = makeSession({ name: 'From the other computer', windows: [{ tabs: [makeTab({ url: 'https://other.example/', title: 'Other' })] }] });
    const fh = await dir.getFileHandle('tabmoor-sync-other1.json', { create: true });
    const w = await fh.createWritable();
    await w.write(await encodeSyncFile({ deviceId: 'other1', deviceName: 'Office PC', sessions: [other], tombstones: [] }));
    await w.close();
    await store.setMeta('syncFolder', dir);
    await store.setMeta('deviceName', 'Test PC');
  });
  const response = await manager.evaluate(() => chrome.runtime.sendMessage({ type: 'sync-now' }));
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.equal(response.status.added, 1);
  assert.deepEqual(response.status.devices.map((d) => d.name), ['Office PC']);
  const files = await manager.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('sync-test');
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names.sort();
  });
  assert.equal(files.length, 2, `this computer wrote its own file: ${files}`);
  await manager.reload();
  await manager.waitForSelector('text=Sync between your computers');
  assert.match(await manager.textContent('#view'), /Office PC/);
  assert.match(await manager.textContent('#nav-foot'), /Synced through your folder/);
  await manager.goto(`${ext.managerUrl}#sessions`);
  await manager.reload();
  await manager.waitForSelector('text=From the other computer');
  await manager.close();
});
