import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session } from './helpers.js';
import {
  createSnapshot,
  snapshotBeforeChange,
  verifySnapshot,
  readSnapshotPayload,
  restoreSnapshot,
  selectSnapshotsToPrune,
  pruneSnapshots,
  isBackupDue,
} from '../../src/lib/backup.js';

const DAY = 86400000;

async function seed(store) {
  const a = session('A', ['https://a.com', 'https://a.com/2']);
  const b = session('B', ['https://b.com']);
  await store.putSessions([a, b]);
  return { a, b };
}

test('creates a verified snapshot with metadata', async () => {
  const store = await freshStore();
  await seed(store);
  const r = await createSnapshot(store, { reason: 'manual', now: 1000 });
  assert.equal(r.created, true);
  assert.equal(r.snapshot.sessionCount, 2);
  assert.equal(r.snapshot.tabCount, 3);
  assert.ok(r.snapshot.bytes > 0);
  assert.equal((await verifySnapshot(store, r.snapshot.id)).ok, true);
  assert.equal((await store.getMeta('lastBackup')).snapshotId, r.snapshot.id);
});

test('does not store the same state twice, and skips an empty database', async () => {
  const store = await freshStore();
  assert.deepEqual(
    { created: false, reason: 'empty' },
    { created: false, reason: (await createSnapshot(store)).reason },
  );
  await seed(store);
  assert.equal((await createSnapshot(store, { now: 1 })).created, true);
  const again = await createSnapshot(store, { now: 2 });
  assert.equal(again.created, false);
  assert.equal(again.reason, 'unchanged');
  assert.equal((await store.listSnapshots()).length, 1);
});

test('detects a corrupted snapshot through its checksum', async () => {
  const store = await freshStore();
  await seed(store);
  const { snapshot } = await createSnapshot(store, { now: 1 });
  const raw = await store.getSnapshot(snapshot.id);
  raw.data = new Uint8Array(raw.data); // copy
  raw.data[raw.data.length - 5] ^= 0xff;
  await store.putSnapshot(raw);
  const check = await verifySnapshot(store, snapshot.id);
  assert.equal(check.ok, false);
  assert.match(check.error, /checksum|corrupt/i);
  await assert.rejects(readSnapshotPayload(store, snapshot.id), /checksum|corrupt/i);
});

test('restoreSnapshot brings back deleted sessions and can itself be undone', async () => {
  const store = await freshStore();
  const { a, b } = await seed(store);
  const { snapshot } = await createSnapshot(store, { reason: 'manual', now: 1000 });

  await store.purgeSession(a.id); // simulate losing data
  await store.softDeleteSession(b.id, 2000);
  assert.equal((await store.listSessions()).length, 0);

  const result = await restoreSnapshot(store, snapshot.id, { now: 3000 });
  assert.equal(result.restored, 2);
  const live = await store.listSessions();
  assert.equal(live.length, 2);
  assert.equal(live.find((s) => s.id === a.id).tabCount, 2);

  const snaps = await store.listSnapshots();
  assert.ok(snaps.some((s) => s.reason === 'before-restore'), 'a before-restore snapshot exists');
});

test('restore keeps sessions that were created after the snapshot', async () => {
  const store = await freshStore();
  await seed(store);
  const { snapshot } = await createSnapshot(store, { reason: 'manual', now: 1 });
  const later = session('Later', ['https://later.com']);
  await store.putSession(later);
  await restoreSnapshot(store, snapshot.id);
  assert.ok(await store.getSession(later.id));
});

test('snapshotBeforeChange is throttled to once a minute', async () => {
  const store = await freshStore();
  const { a } = await seed(store);
  assert.equal((await snapshotBeforeChange(store, 1_000_000)).created, true);
  await store.updateSession(a.id, (s) => {
    s.name = 'renamed';
  }, 1_000_100);
  assert.equal((await snapshotBeforeChange(store, 1_000_000 + 30_000)).reason, 'throttled');
  await store.updateSession(a.id, (s) => {
    s.name = 'renamed again';
  }, 1_000_200);
  assert.equal((await snapshotBeforeChange(store, 1_000_000 + 61_000)).created, true);
});

test('selectSnapshotsToPrune keeps recent ones, one per earlier day, and manual ones', () => {
  const now = 100 * DAY;
  const list = [];
  // 25 snapshots in the last few hours
  for (let i = 0; i < 25; i++) list.push({ id: `recent${i}`, createdAt: now - i * 60_000, reason: 'scheduled' });
  // three on the same earlier day, plus one a week back, plus one beyond the 30-day window
  const day5 = now - 5 * DAY; // start of a UTC day, so the offsets below stay within it
  list.push({ id: 'day5-a', createdAt: day5 + 5 * 3600_000, reason: 'scheduled' });
  list.push({ id: 'day5-b', createdAt: day5 + 3 * 3600_000, reason: 'scheduled' });
  list.push({ id: 'day5-c', createdAt: day5 + 1 * 3600_000, reason: 'scheduled' });
  list.push({ id: 'day7', createdAt: now - 7 * DAY, reason: 'scheduled' });
  list.push({ id: 'ancient', createdAt: now - 60 * DAY, reason: 'scheduled' });
  list.push({ id: 'ancient-manual', createdAt: now - 60 * DAY, reason: 'manual' });

  const doomed = new Set(selectSnapshotsToPrune(list, now));
  for (let i = 0; i < 20; i++) assert.equal(doomed.has(`recent${i}`), false, `recent${i} kept`);
  for (let i = 20; i < 25; i++) assert.equal(doomed.has(`recent${i}`), true, `recent${i} pruned`);
  assert.equal(doomed.has('day5-a'), false);
  assert.equal(doomed.has('day5-b'), true);
  assert.equal(doomed.has('day5-c'), true);
  assert.equal(doomed.has('day7'), false);
  assert.equal(doomed.has('ancient'), true);
  assert.equal(doomed.has('ancient-manual'), false);
});

test('pruneSnapshots deletes the selected snapshots from storage', async () => {
  const store = await freshStore();
  const { a } = await seed(store);
  for (let i = 0; i < 4; i++) {
    await store.updateSession(a.id, (s) => {
      s.name = `v${i}`;
    }, 1000 + i);
    await createSnapshot(store, { reason: 'scheduled', now: 1000 + i });
  }
  const removed = await pruneSnapshots(store, 2000, { keepRecent: 2, keepDays: 0 });
  assert.equal(removed, 2);
  assert.equal((await store.listSnapshots()).length, 2);
});

test('isBackupDue follows the configured interval', () => {
  assert.equal(isBackupDue([], 0, 6), true);
  assert.equal(isBackupDue([{ createdAt: 0 }], 5 * 3600_000, 6), false);
  assert.equal(isBackupDue([{ createdAt: 0 }], 6 * 3600_000, 6), true);
});
