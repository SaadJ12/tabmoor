import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session, tab } from './helpers.js';
import { DEFAULT_SETTINGS } from '../../src/lib/storage.js';

test('saves and reads back a session', async () => {
  const store = await freshStore();
  const s = session('Research', ['https://a.com', 'https://b.com']);
  await store.putSession(s);
  const got = await store.getSession(s.id);
  assert.equal(got.name, 'Research');
  assert.equal(got.tabCount, 2);
  assert.deepEqual(
    got.windows[0].tabs.map((t) => t.url),
    ['https://a.com', 'https://b.com'],
  );
});

test('soft delete moves a session to the trash and undelete brings it back', async () => {
  const store = await freshStore();
  const s = session('Temp', ['https://a.com']);
  await store.putSession(s);
  await store.softDeleteSession(s.id, 1000);
  assert.equal((await store.listSessions()).length, 0);
  const trash = await store.listSessions({ trash: true });
  assert.equal(trash.length, 1);
  assert.equal(trash[0].deletedAt, 1000);
  await store.undeleteSession(s.id);
  assert.equal((await store.listSessions()).length, 1);
});

test('purgeTrashOlderThan removes only old trash', async () => {
  const store = await freshStore();
  const old = session('old', ['https://a.com']);
  const recent = session('recent', ['https://b.com']);
  const live = session('live', ['https://c.com']);
  await store.putSessions([old, recent, live]);
  const DAY = 86400000;
  await store.softDeleteSession(old.id, 0);
  await store.softDeleteSession(recent.id, 29 * DAY);
  const purged = await store.purgeTrashOlderThan(30 * DAY, 31 * DAY);
  assert.equal(purged, 1);
  assert.equal(await store.getSession(old.id), undefined);
  assert.ok(await store.getSession(recent.id));
  assert.ok(await store.getSession(live.id));
});

test('updateSession is atomic, recounts tabs and cancels on false', async () => {
  const store = await freshStore();
  const s = session('S', ['https://a.com', 'https://b.com', 'https://c.com']);
  await store.putSession(s);

  const updated = await store.updateSession(
    s.id,
    (draft) => {
      draft.windows[0].tabs.splice(1, 1);
    },
    5000,
  );
  assert.equal(updated.tabCount, 2);
  assert.equal(updated.updatedAt, 5000);

  const cancelled = await store.updateSession(s.id, () => false);
  assert.equal(cancelled, null);
  assert.equal((await store.getSession(s.id)).tabCount, 2);
  assert.equal(await store.updateSession('missing', () => {}), null);
});

test('removing the last tab sends the session to the trash', async () => {
  const store = await freshStore();
  const s = session('One', ['https://a.com']);
  await store.putSession(s);
  const after = await store.updateSession(s.id, (d) => {
    d.windows[0].tabs.length = 0;
  });
  assert.equal(after.tabCount, 0);
  assert.notEqual(after.deletedAt, null);
});

test('markOpened does not change updatedAt', async () => {
  const store = await freshStore();
  const s = session('S', ['https://a.com']);
  await store.putSession(s);
  const opened = await store.markOpened(s.id, 9999);
  assert.equal(opened.lastOpenedAt, 9999);
  assert.equal(opened.updatedAt, s.updatedAt);
});

test('trimAutosaves keeps the newest and leaves manual sessions alone', async () => {
  const store = await freshStore();
  for (let i = 0; i < 5; i++) {
    await store.putSession(session(`auto ${i}`, [`https://a.com/${i}`], { source: 'auto', now: 1000 + i }));
  }
  const manual = session('mine', ['https://m.com'], { now: 1 });
  await store.putSession(manual);
  const removed = await store.trimAutosaves(2);
  assert.equal(removed, 3);
  const left = await store.listSessions();
  assert.equal(left.filter((s) => s.source === 'auto').length, 2);
  assert.ok(left.find((s) => s.id === manual.id));
  assert.deepEqual(
    left.filter((s) => s.source === 'auto').map((s) => s.name).sort(),
    ['auto 3', 'auto 4'],
  );
});

test('settings merge with defaults and ignore unknown keys or wrong types', async () => {
  const store = await freshStore();
  assert.deepEqual(await store.getSettings(), { ...DEFAULT_SETTINGS });
  const next = await store.setSettings({ lazyRestore: false, autosaveMinutes: 30, bogus: 1, theme: 5 });
  assert.equal(next.lazyRestore, false);
  assert.equal(next.autosaveMinutes, 30);
  assert.equal(next.theme, 'system');
  assert.equal('bogus' in next, false);
});

test('meta values round trip', async () => {
  const store = await freshStore();
  assert.equal(await store.getMeta('x', 'fallback'), 'fallback');
  await store.setMeta('x', { a: 1 });
  assert.deepEqual(await store.getMeta('x'), { a: 1 });
});

test('a failing mutator aborts the transaction without writing', async () => {
  const store = await freshStore();
  const s = session('S', ['https://a.com', 'https://b.com']);
  await store.putSession(s);
  await assert.rejects(
    store.updateSession(s.id, (d) => {
      d.windows[0].tabs.pop();
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal((await store.getSession(s.id)).tabCount, 2);
});

test('tab ids survive a round trip', async () => {
  const store = await freshStore();
  const t = tab('https://a.com');
  const s = session('S', [t]);
  await store.putSession(s);
  assert.equal((await store.getSession(s.id)).windows[0].tabs[0].id, t.id);
});
