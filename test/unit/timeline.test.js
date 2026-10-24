import test from 'node:test';
import assert from 'node:assert/strict';
import { freshStore, session } from './helpers.js';
import { selectAutosavesToTrim, thinTimeline } from '../../src/lib/autosave.js';
import { backupSet, AUTOSAVES_IN_BACKUP } from '../../src/lib/backup.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 24, 12, 0);

function auto(id, createdAt) {
  return { id, source: 'auto', createdAt };
}

test('keeps the newest ones, one per hour for 48 hours, one per day for 30 days', () => {
  const list = [];
  // An auto-save every 10 minutes for 40 days.
  for (let t = NOW; t > NOW - 40 * DAY; t -= 10 * MIN) list.push(auto(`a${t}`, t));
  const doomed = new Set(selectAutosavesToTrim(list, NOW, { keepRecent: 12 }));
  const kept = list.filter((s) => !doomed.has(s.id));
  assert.ok(kept.length <= 12 + 49 + 31, `kept ${kept.length}`);
  assert.ok(kept.length >= 12 + 40, `kept ${kept.length}`);
  // The newest 12 are all kept.
  for (const s of list.slice(0, 12)) assert.ok(!doomed.has(s.id));
  // Nothing older than 30 days survives.
  assert.ok(kept.every((s) => NOW - s.createdAt <= 30 * DAY));
  // Every one of the last 48 hours still has an entry.
  for (let hr = 0; hr < 48; hr++) {
    const from = NOW - (hr + 1) * HOUR;
    assert.ok(kept.some((s) => s.createdAt > from && s.createdAt <= from + HOUR), `hour ${hr}`);
  }
});

test('never touches sessions that are not auto-saves', () => {
  const list = [auto('a', NOW - 90 * DAY), { id: 'm', source: 'manual', createdAt: NOW - 90 * DAY }];
  assert.deepEqual(selectAutosavesToTrim(list, NOW, { keepRecent: 0 }), ['a']);
});

test('thinTimeline deletes only the thinned auto-saves from the store', async () => {
  const store = await freshStore();
  const manual = session('Mine', ['https://a.com'], { now: NOW - 100 * DAY });
  const old = session('Old auto', ['https://b.com'], { source: 'auto', now: NOW - 100 * DAY });
  const recent = session('Recent auto', ['https://c.com'], { source: 'auto', now: NOW - HOUR });
  await store.putSessions([manual, old, recent]);
  assert.equal(await thinTimeline(store, { now: NOW, keepRecent: 0 }), 1);
  assert.ok(await store.getSession(manual.id));
  assert.ok(await store.getSession(recent.id));
  assert.equal(await store.getSession(old.id), undefined);
});

test('backups include every session but only the newest auto-saves', () => {
  const sessions = [{ id: 'm', source: 'manual', createdAt: 1 }];
  for (let i = 0; i < 40; i++) sessions.push(auto(`a${i}`, NOW - i * HOUR));
  const set = backupSet(sessions);
  assert.equal(set.filter((s) => s.source === 'auto').length, AUTOSAVES_IN_BACKUP);
  assert.ok(set.some((s) => s.id === 'm'));
  assert.ok(set.some((s) => s.id === 'a0'));
  assert.ok(!set.some((s) => s.id === 'a39'));
});
