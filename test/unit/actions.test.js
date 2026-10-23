import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session, tab } from './helpers.js';
import {
  renameSession,
  deleteSession,
  removeTab,
  undoRemoveTab,
  insertTab,
  moveTab,
  dedupeSession,
  keepAutosave,
  savedUrlSet,
  replaceWithCaptured,
  revertReplace,
} from '../../src/lib/actions.js';

const urls = (s) => s.windows.flatMap((w) => w.tabs.map((t) => t.url));

async function setup() {
  const store = await freshStore();
  const a = session('A', ['https://a1.com', 'https://a2.com', 'https://a3.com']);
  const b = session('B', ['https://b1.com', 'https://b2.com']);
  await store.putSessions([a, b]);
  return { store, a, b };
}

test('rename trims, rejects empty names', async () => {
  const { store, a } = await setup();
  assert.equal((await renameSession(store, a.id, '  New  ')).name, 'New');
  assert.equal(await renameSession(store, a.id, '   '), null);
  assert.equal((await store.getSession(a.id)).name, 'New');
});

test('deleteSession is recoverable and takes a safety snapshot first', async () => {
  const { store, a } = await setup();
  await deleteSession(store, a.id, 5_000_000);
  assert.equal((await store.listSessions()).length, 1);
  assert.equal((await store.listSessions({ trash: true })).length, 1);
  const snaps = await store.listSnapshots();
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].sessionCount, 2, 'snapshot holds the state before the delete');
});

test('removeTab returns what is needed to undo it', async () => {
  const { store, a } = await setup();
  const target = a.windows[0].tabs[1];
  const res = await removeTab(store, a.id, target.id);
  assert.equal(res.tab.url, 'https://a2.com');
  assert.deepEqual(urls(res.session), ['https://a1.com', 'https://a3.com']);
  assert.equal(await removeTab(store, a.id, 'nope'), null);
});

test('undoRemoveTab restores the tab at its old position, even after the session was emptied', async () => {
  const { store, a, b } = await setup();
  const removed = await removeTab(store, a.id, a.windows[0].tabs[1].id);
  await undoRemoveTab(store, a.id, removed);
  assert.deepEqual(urls(await store.getSession(a.id)), ['https://a1.com', 'https://a2.com', 'https://a3.com']);

  await removeTab(store, b.id, b.windows[0].tabs[0].id);
  const last = await removeTab(store, b.id, b.windows[0].tabs[1].id);
  assert.equal((await store.listSessions({ trash: true })).length, 1);
  await undoRemoveTab(store, b.id, last);
  const back = await store.getSession(b.id);
  assert.equal(back.deletedAt, null);
  assert.deepEqual(urls(back), ['https://b2.com']);
});

test('removing the last tab of a session sends it to the trash', async () => {
  const { store, b } = await setup();
  await removeTab(store, b.id, b.windows[0].tabs[0].id);
  await removeTab(store, b.id, b.windows[0].tabs[1].id);
  assert.equal((await store.listSessions({ trash: true })).length, 1);
});

test('insertTab appends or inserts before a neighbour and refuses unsavable urls', async () => {
  const { store, a } = await setup();
  const r1 = await insertTab(store, a.id, { url: 'https://new.com', title: 'New' });
  assert.equal(r1.tabIndex, 3);
  const r2 = await insertTab(store, a.id, { url: 'https://first.com' }, { beforeTabId: a.windows[0].tabs[0].id });
  assert.equal(r2.tabIndex, 0);
  assert.deepEqual(urls((await store.getSession(a.id))).slice(0, 2), ['https://first.com', 'https://a1.com']);
  assert.equal(await insertTab(store, a.id, { url: 'javascript:1' }), null);
});

test('moveTab reorders within a session', async () => {
  const { store, a } = await setup();
  const [t1, t2, t3] = a.windows[0].tabs;
  await moveTab(store, { fromSessionId: a.id, tabId: t3.id, toSessionId: a.id, beforeTabId: t1.id });
  assert.deepEqual(urls(await store.getSession(a.id)), ['https://a3.com', 'https://a1.com', 'https://a2.com']);
  await moveTab(store, { fromSessionId: a.id, tabId: t3.id, toSessionId: a.id, beforeTabId: null });
  assert.deepEqual(urls(await store.getSession(a.id)), ['https://a1.com', 'https://a2.com', 'https://a3.com']);
  assert.equal(await moveTab(store, { fromSessionId: a.id, tabId: t2.id, toSessionId: a.id, beforeTabId: t2.id }), null);
});

test('moveTab between sessions adds to the target and removes from the source', async () => {
  const { store, a, b } = await setup();
  const moving = a.windows[0].tabs[1];
  await moveTab(store, { fromSessionId: a.id, tabId: moving.id, toSessionId: b.id, beforeTabId: b.windows[0].tabs[1].id });
  assert.deepEqual(urls(await store.getSession(a.id)), ['https://a1.com', 'https://a3.com']);
  assert.deepEqual(urls(await store.getSession(b.id)), ['https://b1.com', 'https://a2.com', 'https://b2.com']);
});

test('moveTab of an unknown tab changes nothing', async () => {
  const { store, a, b } = await setup();
  assert.equal(await moveTab(store, { fromSessionId: a.id, tabId: 'ghost', toSessionId: b.id }), null);
  assert.equal((await store.getSession(b.id)).tabCount, 2);
});

test('dedupeSession keeps the first of each address', async () => {
  const store = await freshStore();
  const s = session('D', [tab('https://x.com'), tab('https://y.com'), tab('https://x.com'), tab('https://x.com')]);
  await store.putSession(s);
  assert.equal(await dedupeSession(store, s.id), 2);
  assert.deepEqual(urls(await store.getSession(s.id)), ['https://x.com', 'https://y.com']);
  assert.equal(await dedupeSession(store, s.id), 0);
});

test('keepAutosave converts an auto-save to a manual session', async () => {
  const store = await freshStore();
  const s = session('Auto-save, today', ['https://a.com'], { source: 'auto' });
  await store.putSession(s);
  const kept = await keepAutosave(store, s.id);
  assert.equal(kept.source, 'manual');
  assert.equal(kept.name, 'today');
  await store.trimAutosaves(0);
  assert.ok(await store.getSession(s.id));
});

test('savedUrlSet ignores trashed sessions', async () => {
  const { store, a, b } = await setup();
  await store.softDeleteSession(b.id);
  const set = await savedUrlSet(store);
  assert.ok(set.has('https://a1.com'));
  assert.ok(!set.has('https://b1.com'));
});

test('replaceWithCaptured swaps the tabs but keeps name and id, and can be reverted', async () => {
  const { store, a } = await setup();
  const captured = {
    windows: [{ tabs: [tab('https://new1.com'), tab('https://new2.com')] }],
    groups: [{ id: 'g1', title: 'New', color: 'red', collapsed: false }],
  };
  const res = await replaceWithCaptured(store, a.id, captured);
  assert.equal(res.session.id, a.id);
  assert.equal(res.session.name, 'A');
  assert.deepEqual(urls(res.session), ['https://new1.com', 'https://new2.com']);
  assert.equal(res.session.tabCount, 2);
  assert.equal(res.session.groups[0].title, 'New');
  assert.ok((await store.listSnapshots()).length >= 1, 'a safety snapshot was taken first');

  await revertReplace(store, a.id, res.previous);
  const back = await store.getSession(a.id);
  assert.deepEqual(urls(back), ['https://a1.com', 'https://a2.com', 'https://a3.com']);
  assert.equal(back.tabCount, 3);
});

test('replaceWithCaptured refuses an empty capture and leaves the session alone', async () => {
  const { store, a } = await setup();
  assert.equal(await replaceWithCaptured(store, a.id, { windows: [], groups: [] }), null);
  assert.equal((await store.getSession(a.id)).tabCount, 3);
});
