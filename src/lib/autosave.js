// Periodic automatic capture of everything that is open, so a crash or a stray
// "close window" never costs more than a few minutes of work.
import { captureWindows } from './capture.js';
import { makeSession, fingerprint, defaultSessionName } from './model.js';
import { createSnapshot, pruneSnapshots, isBackupDue } from './backup.js';

export async function runAutosave(store, api, { now = Date.now(), keep = 12 } = {}) {
  const captured = await captureWindows(api, { scope: 'all' });
  if (!captured.windows.length) return { saved: false, reason: 'nothing-open' };

  const fp = fingerprint(captured.windows);
  if ((await store.getMeta('autosaveFingerprint')) === fp) return { saved: false, reason: 'unchanged' };

  const session = makeSession({
    name: `Auto-save, ${defaultSessionName(now)}`,
    windows: captured.windows,
    groups: captured.groups,
    source: 'auto',
    now,
  });
  await store.putSession(session);
  await store.setMeta('autosaveFingerprint', fp);
  await thinTimeline(store, { now, keepRecent: keep });
  return { saved: true, session };
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// The timeline: keep the newest `keepRecent` auto-saves, then the newest one of each hour for the
// last `hourlyHours` hours, then the newest one of each day for the last `dailyDays` days. That is
// at most about keepRecent + 48 + 30 entries, so the manager and the backups stay small.
// Pure: returns the ids to delete.
export function selectAutosavesToTrim(list, now = Date.now(), { keepRecent = 12, hourlyHours = 48, dailyDays = 30 } = {}) {
  const sorted = list.filter((s) => s.source === 'auto').sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set(sorted.slice(0, keepRecent).map((s) => s.id));
  const hours = new Set();
  const days = new Set();
  for (const s of sorted) {
    const age = now - s.createdAt;
    if (age <= hourlyHours * HOUR) {
      const hour = Math.floor(s.createdAt / HOUR);
      if (!hours.has(hour)) { hours.add(hour); keep.add(s.id); }
    } else if (age <= dailyDays * DAY) {
      const day = Math.floor(s.createdAt / DAY);
      if (!days.has(day)) { days.add(day); keep.add(s.id); }
    }
  }
  return sorted.filter((s) => !keep.has(s.id)).map((s) => s.id);
}

export async function thinTimeline(store, { now = Date.now(), keepRecent = 12 } = {}) {
  const doomed = selectAutosavesToTrim(await store.listSessions({ source: 'auto' }), now, { keepRecent });
  for (const id of doomed) await store.purgeSession(id);
  return doomed.length;
}

// Called from an alarm: takes a snapshot when one is due, then prunes old ones.
export async function runScheduledBackup(store, { now = Date.now(), intervalHours = 6 } = {}) {
  const snapshots = await store.listSnapshots();
  let result = { created: false, reason: 'not-due' };
  if (isBackupDue(snapshots, now, intervalHours)) {
    result = await createSnapshot(store, { reason: 'scheduled', now });
  }
  await pruneSnapshots(store, now);
  return result;
}
