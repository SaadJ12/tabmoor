import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session } from './helpers.js';
import { normalizeSession, cleanTags, cleanColor, cleanNote, MAX_TAGS } from '../../src/lib/model.js';
import { createSnapshot, restoreSnapshot, verifySnapshot } from '../../src/lib/backup.js';
import { exportJson, parseImport } from '../../src/lib/io.js';
import { searchSessions, allTags, filterByTag } from '../../src/lib/search.js';
import { updateDetails } from '../../src/lib/actions.js';

function detailed() {
  const s = session('Research', ['https://a.com', 'https://b.com']);
  s.tags = ['Work', 'reading'];
  s.color = 'blue';
  s.note = 'Read before Friday';
  s.workspace = true;
  return s;
}

test('cleanTags trims, removes duplicates ignoring case, and caps the count', () => {
  assert.deepEqual(cleanTags(['  Work ', 'work', 'a   b', '', 5, null]), ['Work', 'a b']);
  assert.equal(cleanTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, MAX_TAGS);
  assert.deepEqual(cleanTags('nope'), []);
  assert.equal(cleanColor('blue'), 'blue');
  assert.equal(cleanColor('neon'), null);
  assert.equal(cleanNote(42), '');
});

test('normalizeSession keeps tags, colour, note and the workspace flag, and defaults old records', () => {
  const s = normalizeSession(JSON.parse(JSON.stringify(detailed())));
  assert.deepEqual(s.tags, ['Work', 'reading']);
  assert.equal(s.color, 'blue');
  assert.equal(s.note, 'Read before Friday');
  assert.equal(s.workspace, true);
  const old = normalizeSession({ name: 'Old', windows: [{ tabs: [{ url: 'https://a.com' }] }] });
  assert.deepEqual([old.tags, old.color, old.note, old.workspace], [[], null, '', false]);
});

test('a backup and restore keeps every new field', async () => {
  const store = await freshStore();
  const s = detailed();
  await store.putSession(s);
  const snap = await createSnapshot(store, { reason: 'manual', now: 1000 });
  assert.equal((await verifySnapshot(store, snap.snapshot.id)).ok, true);
  await store.purgeSession(s.id);
  await restoreSnapshot(store, snap.snapshot.id, { now: 2000 });
  const back = await store.getSession(s.id);
  assert.deepEqual([back.tags, back.color, back.note, back.workspace], [['Work', 'reading'], 'blue', 'Read before Friday', true]);
});

test('JSON export and import keep every new field', () => {
  const parsed = parseImport(exportJson([detailed()]));
  const back = parsed.sessions[0];
  assert.deepEqual([back.tags, back.color, back.note, back.workspace], [['Work', 'reading'], 'blue', 'Read before Friday', true]);
});

test('search finds sessions by tag and note; tags can be listed and filtered', () => {
  const a = detailed();
  const b = session('Other', ['https://c.com']);
  b.tags = ['work'];
  assert.equal(searchSessions([a, b], 'friday').length, 1);
  assert.equal(searchSessions([a, b], 'reading').length, 1);
  assert.deepEqual(allTags([a, b]), ['Work', 'reading']);
  assert.equal(filterByTag([a, b], 'WORK').length, 2);
  assert.equal(filterByTag([a, b], 'reading').length, 1);
  assert.equal(filterByTag([a, b], '').length, 2);
});

test('updateDetails changes only the fields given and cleans them', async () => {
  const store = await freshStore();
  const s = detailed();
  await store.putSession(s);
  await updateDetails(store, s.id, { tags: ['x', 'X', ' y '] }, 5000);
  let back = await store.getSession(s.id);
  assert.deepEqual(back.tags, ['x', 'y']);
  assert.equal(back.note, 'Read before Friday');
  await updateDetails(store, s.id, { color: 'neon', note: 'n' }, 6000);
  back = await store.getSession(s.id);
  assert.equal(back.color, null);
  assert.equal(back.note, 'n');
  assert.equal(back.updatedAt, 6000);
});
