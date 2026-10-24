import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session } from './helpers.js';
import { encodeSyncFile, decodeSyncFile, mergeSync, syncWithFolder, fileNameFor, getDeviceId, FILE_PREFIX } from '../../src/lib/sync.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 9, 24, 12);

// An in-memory stand-in for a folder handle (the same calls Tabmoor makes on a real one).
function fakeFolder(initial = {}) {
  const files = new Map(Object.entries(initial));
  const handle = (name) => ({
    kind: 'file',
    async getFile() {
      return { text: async () => files.get(name) };
    },
    async createWritable() {
      let buf = '';
      return { async write(t) { buf += t; }, async close() { files.set(name, buf); } };
    },
  });
  return {
    files,
    async *entries() {
      for (const name of [...files.keys()]) yield [name, handle(name)];
    },
    async getFileHandle(name, { create } = {}) {
      if (!files.has(name) && !create) throw new Error('NotFound');
      if (!files.has(name)) files.set(name, '');
      return handle(name);
    },
  };
}

function at(s, updatedAt, extra = {}) {
  return { ...s, createdAt: Math.min(s.createdAt, updatedAt), updatedAt, ...extra };
}

test('a sync file round-trips, with and without a passphrase', async () => {
  const s = session('A', ['https://a.com']);
  const plain = await encodeSyncFile({ deviceId: 'd1', deviceName: 'Laptop', sessions: [s], tombstones: [{ id: 'x', at: NOW }], now: NOW });
  const back = await decodeSyncFile(plain);
  assert.equal(back.ok, true);
  assert.equal(back.file.sessions[0].name, 'A');
  assert.equal(back.file.deviceName, 'Laptop');

  const secret = await encodeSyncFile({ deviceId: 'd1', sessions: [s], tombstones: [], passphrase: 'correct horse', now: NOW });
  assert.ok(!secret.includes('https://a.com'), 'the encrypted file does not contain addresses in plain text');
  assert.equal((await decodeSyncFile(secret, { passphrase: 'correct horse' })).ok, true);
  assert.match((await decodeSyncFile(secret, { passphrase: 'wrong' })).problem, /does not match/);
  assert.match((await decodeSyncFile(secret)).problem, /passphrase/);
});

test('damaged, half-synced and newer-version files are reported, never read as empty', async () => {
  const good = await encodeSyncFile({ deviceId: 'd1', sessions: [], tombstones: [], now: NOW });
  assert.match((await decodeSyncFile(good.slice(0, 40))).problem, /incomplete or damaged/);
  assert.match((await decodeSyncFile(JSON.stringify({ ...JSON.parse(good), schema: 99 }))).problem, /newer version/);
  assert.match((await decodeSyncFile(JSON.stringify({ ...JSON.parse(good), payload: 'AAAA' }))).problem, /incomplete or damaged/);
  assert.match((await decodeSyncFile('{"app":"other"}')).problem, /Not a Tabmoor/);
});

test('merge: new sessions are added and the newest edit wins', () => {
  const base = session('Shared', ['https://a.com']);
  const local = [at(base, NOW - 2 * DAY)];
  const remoteEdit = at({ ...base, name: 'Shared (edited there)' }, NOW - DAY);
  const brandNew = session('Only there', ['https://b.com']);
  const r = mergeSync(local, [{ sessions: [remoteEdit, brandNew], tombstones: [] }], [], NOW);
  assert.deepEqual(r.stats, { added: 1, updated: 1, trashed: 0 });
  assert.equal(r.writes.find((s) => s.id === base.id).name, 'Shared (edited there)');

  const older = at({ ...base, name: 'Old' }, NOW - 3 * DAY);
  assert.equal(mergeSync(local, [{ sessions: [older], tombstones: [] }], [], NOW).writes.length, 0);
});

test('merge: an edit on one computer and a trash on the other: the newer one wins', () => {
  const base = session('S', ['https://a.com']);
  const localEdited = at({ ...base, name: 'Edited here' }, NOW - DAY);
  const remoteTrashed = at({ ...base, deletedAt: NOW - 2 * DAY }, NOW - 2 * DAY);
  assert.equal(mergeSync([localEdited], [{ sessions: [remoteTrashed], tombstones: [] }], [], NOW).writes.length, 0);
  const remoteTrashedLater = at({ ...base, deletedAt: NOW - 1000 }, NOW - 1000);
  const w = mergeSync([localEdited], [{ sessions: [remoteTrashedLater], tombstones: [] }], [], NOW).writes;
  assert.equal(w[0].deletedAt, NOW - 1000); // goes to the trash, not deleted
});

test('merge: deleted for good elsewhere moves it to the trash here, and it is not brought back', () => {
  const s = at(session('Gone', ['https://a.com']), NOW - 2 * DAY);
  const r = mergeSync([s], [{ sessions: [], tombstones: [{ id: s.id, at: NOW - DAY }] }], [], NOW);
  assert.equal(r.stats.trashed, 1);
  assert.equal(r.writes[0].deletedAt, NOW);
  assert.equal(r.writes[0].updatedAt, s.updatedAt, 'updatedAt is unchanged so the tombstone keeps winning');
  // Another computer still has the old copy: it must not come back here.
  const r2 = mergeSync([], [{ sessions: [s], tombstones: [] }], [{ id: s.id, at: NOW - DAY }], NOW);
  assert.equal(r2.writes.length, 0);
  // But an edit made after the deletion wins (someone kept working on it).
  const later = at(s, NOW - 1000);
  assert.equal(mergeSync([], [{ sessions: [later], tombstones: [] }], [{ id: s.id, at: NOW - DAY }], NOW).writes.length, 1);
});

test('merge: auto-saves are never synced', () => {
  const a = session('Auto', ['https://a.com'], { source: 'auto' });
  assert.equal(mergeSync([], [{ sessions: [a], tombstones: [] }], [], NOW).writes.length, 0);
});

test('two computers sharing one folder end up with the same sessions; a damaged file is skipped and reported', async () => {
  const folder = fakeFolder();
  const pc1 = await freshStore();
  const pc2 = await freshStore();
  await pc1.putSession(session('From PC 1', ['https://one.com']));
  await pc2.putSession(session('From PC 2', ['https://two.com']));

  await syncWithFolder(pc1, folder, { deviceName: 'PC 1', now: NOW });
  const s2 = await syncWithFolder(pc2, folder, { deviceName: 'PC 2', now: NOW + 1000 });
  assert.equal(s2.added, 1);
  const s1 = await syncWithFolder(pc1, folder, { deviceName: 'PC 1', now: NOW + 2000 });
  assert.equal(s1.added, 1);
  const names = async (st) => (await st.listSessions()).map((s) => s.name).sort();
  assert.deepEqual(await names(pc1), ['From PC 1', 'From PC 2']);
  assert.deepEqual(await names(pc2), ['From PC 1', 'From PC 2']);
  assert.equal(folder.files.size, 2);
  assert.ok(folder.files.has(fileNameFor(await getDeviceId(pc1))));

  // A half-synced file from a third computer is reported, and nothing is lost.
  folder.files.set(`${FILE_PREFIX}broken.json`, '{"app":"tabmoor","kind":"sy');
  const s3 = await syncWithFolder(pc1, folder, { now: NOW + 3000 });
  assert.equal(s3.ok, false);
  assert.equal(s3.problems.length, 1);
  assert.deepEqual(await names(pc1), ['From PC 1', 'From PC 2']);
});

test('deleting for good on one computer reaches the other as a trashed session', async () => {
  const folder = fakeFolder();
  const pc1 = await freshStore();
  const pc2 = await freshStore();
  const s = session('Temporary', ['https://t.com'], { now: NOW - DAY });
  await pc1.putSession(s);
  await syncWithFolder(pc1, folder, { now: NOW });
  await syncWithFolder(pc2, folder, { now: NOW + 1000 });
  assert.equal((await pc2.listSessions()).length, 1);

  await pc1.softDeleteSession(s.id, NOW + 2000);
  await pc1.emptyTrash(NOW + 3000);
  await syncWithFolder(pc1, folder, { now: NOW + 4000 });
  const r = await syncWithFolder(pc2, folder, { now: NOW + 5000 });
  assert.equal((await pc2.listSessions()).length, 0);
  assert.equal((await pc2.listSessions({ trash: true })).length, 1, 'moved to the trash, not deleted');
  assert.ok(r.trashed + r.updated >= 1);
  // And it does not come back to pc1.
  await syncWithFolder(pc1, folder, { now: NOW + 6000 });
  assert.equal((await pc1.listAllSessions()).length, 0);
});

test('restoring a backup survives the next sync on both computers', async () => {
  const { createSnapshot, restoreSnapshot } = await import('../../src/lib/backup.js');
  const folder = fakeFolder();
  const a = await freshStore();
  const b = await freshStore();
  const s = session('Plan', ['https://plan.com'], { now: NOW - DAY });
  await a.putSession(s);
  await syncWithFolder(a, folder, { now: NOW });
  await syncWithFolder(b, folder, { now: NOW + 1000 });
  const before = await createSnapshot(a, { reason: 'manual', now: NOW + 1500 });

  // B renames it; A picks the change up, then restores the backup from before the rename.
  await b.updateSession(s.id, (x) => { x.name = 'Renamed on B'; }, NOW + 2000);
  await syncWithFolder(b, folder, { now: NOW + 3000 });
  await syncWithFolder(a, folder, { now: NOW + 4000 });
  assert.equal((await a.getSession(s.id)).name, 'Renamed on B');
  await restoreSnapshot(a, before.snapshot.id, { now: NOW + 5000 });
  await syncWithFolder(a, folder, { now: NOW + 6000 });
  await syncWithFolder(b, folder, { now: NOW + 7000 });
  assert.equal((await a.getSession(s.id)).name, 'Plan');
  assert.equal((await b.getSession(s.id)).name, 'Plan', 'the restore reached the other computer');
});

test('a session deleted for good and then restored from a backup stays live', async () => {
  const { createSnapshot, restoreSnapshot } = await import('../../src/lib/backup.js');
  const folder = fakeFolder();
  const a = await freshStore();
  const s = session('Keep me', ['https://k.com'], { now: NOW - DAY });
  await a.putSession(s);
  const snap = await createSnapshot(a, { reason: 'manual', now: NOW });
  await a.softDeleteSession(s.id, NOW + 1000);
  await a.emptyTrash(NOW + 2000);
  await syncWithFolder(a, folder, { now: NOW + 3000 });
  await restoreSnapshot(a, snap.snapshot.id, { now: NOW + 4000 });
  await syncWithFolder(a, folder, { now: NOW + 5000 });
  assert.equal((await a.listSessions()).length, 1);
});

test('a file that cannot be opened (cloud placeholder, upload lock) is skipped and the sync still finishes', async () => {
  const folder = fakeFolder();
  const other = await freshStore();
  await other.putSession(session('Readable', ['https://r.com']));
  await syncWithFolder(other, folder, { deviceName: 'Other', now: NOW });
  const stuck = {
    async *entries() {
      yield* folder.entries();
      yield [`${FILE_PREFIX}placeholder.json`, { kind: 'file', async getFile() { const e = new Error('cloud file not available'); e.name = 'NotReadableError'; throw e; } }];
    },
    getFileHandle: (n, o) => folder.getFileHandle(n, o),
  };
  const me = await freshStore();
  const status = await syncWithFolder(me, stuck, { now: NOW + 1000 });
  assert.equal(status.ok, false);
  assert.match(status.problems[0].problem, /Could not be opened yet/);
  assert.equal(status.added, 1, 'the readable file was still applied');
  assert.ok(folder.files.has(fileNameFor(await getDeviceId(me))), 'this computer still wrote its own file');
});
