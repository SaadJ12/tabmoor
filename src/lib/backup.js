// Versioned backups. A snapshot is a gzip-compressed JSON dump of every session (including
// the trash), written to IndexedDB and then read back and verified. The check is deliberate:
// reviewers of other tools report backups that silently do not happen.
import { normalizeSession, newId, SCHEMA_VERSION } from './model.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

export const BACKUP_APP_ID = 'tabmoor';

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Describes the state being backed up, so identical states are not stored twice.
export function stateKey(sessions) {
  return sessions
    .map((s) => `${s.id}:${s.updatedAt}:${s.deletedAt ?? ''}`)
    .sort()
    .join('|');
}

export function buildPayload(sessions, now = Date.now()) {
  return { app: BACKUP_APP_ID, schema: SCHEMA_VERSION, createdAt: now, sessions };
}

// reason: 'scheduled' | 'before-change' | 'before-restore' | 'manual'
// Auto-saves beyond the newest few are a disposable history (the timeline); leaving them out of
// backups keeps backups small and stops every new auto-save from forcing a new backup.
export const AUTOSAVES_IN_BACKUP = 12;

export function backupSet(all) {
  const autos = all.filter((s) => s.source === 'auto').sort((a, b) => b.createdAt - a.createdAt).slice(0, AUTOSAVES_IN_BACKUP);
  const keep = new Set(autos.map((s) => s.id));
  return all.filter((s) => s.source !== 'auto' || keep.has(s.id));
}

export async function createSnapshot(store, { reason = 'scheduled', now = Date.now(), force = false } = {}) {
  const sessions = backupSet(await store.listAllSessions());
  const key = stateKey(sessions);
  const existing = await store.listSnapshots();
  if (!force && existing.length && existing[0].stateKey === key) {
    return { created: false, reason: 'unchanged', snapshot: existing[0] };
  }
  if (!sessions.length && !force) return { created: false, reason: 'empty', snapshot: null };

  const payload = buildPayload(sessions, now);
  const data = await gzip(JSON.stringify(payload));
  const checksum = await sha256Hex(data);
  const snapshot = {
    id: newId(),
    createdAt: now,
    reason,
    stateKey: key,
    sessionCount: sessions.filter((s) => s.deletedAt == null).length,
    tabCount: sessions.filter((s) => s.deletedAt == null).reduce((n, s) => n + s.tabCount, 0),
    bytes: data.byteLength,
    checksum,
    data,
  };
  await store.putSnapshot(snapshot);

  // Read it back. A backup that cannot be read is worse than none, so report loudly.
  const check = await verifySnapshot(store, snapshot.id);
  if (!check.ok) {
    await store.deleteSnapshot(snapshot.id);
    await store.setMeta('backupError', { at: now, message: check.error });
    throw new Error(`Backup verification failed: ${check.error}`);
  }
  await store.setMeta('lastBackup', { at: now, snapshotId: snapshot.id });
  await store.setMeta('backupError', null);
  const { data: _omit, ...meta } = snapshot;
  return { created: true, snapshot: meta };
}

// Before a destructive change, take a snapshot at most once a minute. The first change in a
// burst captures the state before the burst, which is the one worth keeping.
export async function snapshotBeforeChange(store, now = Date.now()) {
  const existing = await store.listSnapshots();
  const last = existing.find((s) => s.reason === 'before-change');
  if (last && now - last.createdAt < 60 * 1000) return { created: false, reason: 'throttled' };
  return createSnapshot(store, { reason: 'before-change', now });
}

export async function readSnapshotPayload(store, id) {
  const snap = await store.getSnapshot(id);
  if (!snap) throw new Error('Snapshot not found');
  const bytes = snap.data instanceof Uint8Array ? snap.data : new Uint8Array(snap.data);
  if (snap.checksum && (await sha256Hex(bytes)) !== snap.checksum) {
    throw new Error('Snapshot data does not match its checksum (corrupted)');
  }
  const payload = JSON.parse(await gunzip(bytes));
  if (payload?.app !== BACKUP_APP_ID || !Array.isArray(payload.sessions)) {
    throw new Error('Snapshot has an unexpected format');
  }
  return payload;
}

export async function verifySnapshot(store, id) {
  try {
    const snap = await store.getSnapshot(id);
    const payload = await readSnapshotPayload(store, id);
    const usable = payload.sessions.map((s) => normalizeSession(s, { allowEmpty: true })).filter(Boolean);
    if (usable.length !== payload.sessions.length) {
      return { ok: false, error: 'Some sessions in the snapshot could not be read' };
    }
    if (snap.sessionCount != null) {
      const live = usable.filter((s) => s.deletedAt == null).length;
      if (live !== snap.sessionCount) return { ok: false, error: 'Session count does not match' };
    }
    return { ok: true, sessions: usable.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Pure: decides which snapshots to delete. Keeps the newest `keepRecent`, then the newest
// snapshot of each earlier day (up to keepDays), plus manual snapshots (up to keepManual).
export function selectSnapshotsToPrune(list, now = Date.now(), { keepRecent = 20, keepDays = 30, keepManual = 50 } = {}) {
  const sorted = [...list].sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set();
  sorted.slice(0, keepRecent).forEach((s) => keep.add(s.id));
  sorted.filter((s) => s.reason === 'manual').slice(0, keepManual).forEach((s) => keep.add(s.id));
  const seenDays = new Set();
  for (const s of sorted) {
    if (now - s.createdAt > keepDays * DAY) continue;
    const day = Math.floor(s.createdAt / DAY);
    if (!seenDays.has(day)) {
      seenDays.add(day);
      keep.add(s.id);
    }
  }
  return sorted.filter((s) => !keep.has(s.id)).map((s) => s.id);
}

export async function pruneSnapshots(store, now = Date.now(), options) {
  const doomed = selectSnapshotsToPrune(await store.listSnapshots(), now, options);
  for (const id of doomed) await store.deleteSnapshot(id);
  return doomed.length;
}

// mode 'merge' adds missing sessions and replaces ones with the same id; nothing is removed.
// A snapshot of the current state is taken first, so a restore can itself be undone.
export async function restoreSnapshot(store, id, { now = Date.now() } = {}) {
  const payload = await readSnapshotPayload(store, id);
  await createSnapshot(store, { reason: 'before-restore', now });
  // A restore counts as the newest change, so folder sync carries it to the other computers instead
  // of letting an older edit (or a deletion) from elsewhere undo it.
  const sessions = payload.sessions.map((s) => normalizeSession(s, { now, allowEmpty: true })).filter(Boolean).map((s) => ({ ...s, updatedAt: now }));
  await store.putSessions(sessions);
  return { restored: sessions.length, skipped: payload.sessions.length - sessions.length };
}

export function isBackupDue(snapshots, now, intervalHours) {
  if (!snapshots.length) return true;
  return now - snapshots[0].createdAt >= intervalHours * HOUR;
}
