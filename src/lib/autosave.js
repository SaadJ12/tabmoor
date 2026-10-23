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
  await store.trimAutosaves(keep);
  return { saved: true, session };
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
