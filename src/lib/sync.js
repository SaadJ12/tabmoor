// Sync through a folder the user chooses (for example inside OneDrive, Dropbox or Google Drive).
// There is no server: each computer writes its own file into the folder and reads the others'.
//
//   tabmoor-sync-<deviceId>.json  { app, kind: 'sync', schema, deviceId, deviceName, writtenAt, encrypted, payload | (salt, iv, data) }
//   payload (inside, gzip + base64, encrypted with AES-GCM when a passphrase is set): { sessions, tombstones }
//
// Rules:
//   - Per session, the newest change wins (by updatedAt). A safety backup is made before anything
//     is applied, so a lost edit (for example from a wrong computer clock) can be restored.
//   - A session deleted for good on one computer leaves a tombstone. On the others it is moved to
//     the trash, never deleted outright.
//   - Auto-saves are not synced; each computer keeps its own timeline.
//   - A file that cannot be read (half-synced, damaged, a different passphrase, a newer version of
//     Tabmoor) is skipped and reported. It is never treated as "that computer has no sessions".
import { normalizeSession, newId, SCHEMA_VERSION } from './model.js';
import { BACKUP_APP_ID, snapshotBeforeChange } from './backup.js';

export const SYNC_SCHEMA = 1;
export const FILE_PREFIX = 'tabmoor-sync-';
export const TOMBSTONE_DAYS = 120;
const PBKDF2_ROUNDS = 210000;

// ---- encoding -------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function gzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}

async function gunzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encodeSyncFile({ deviceId, deviceName, sessions, tombstones, passphrase = '', now = Date.now() }) {
  const packed = await gzip(enc.encode(JSON.stringify({ sessions, tombstones })));
  const head = { app: BACKUP_APP_ID, kind: 'sync', schema: SYNC_SCHEMA, deviceId, deviceName, writtenAt: now };
  if (!passphrase) return JSON.stringify({ ...head, encrypted: false, payload: toBase64(packed) });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, packed));
  return JSON.stringify({ ...head, encrypted: true, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(data) });
}

// Never throws: returns { ok: true, file } or { ok: false, problem }.
export async function decodeSyncFile(text, { passphrase = '' } = {}) {
  let head;
  try {
    head = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'The file is incomplete or damaged (it may still be syncing)' };
  }
  if (head?.app !== BACKUP_APP_ID || head.kind !== 'sync') return { ok: false, problem: 'Not a Tabmoor sync file' };
  if (!(head.schema <= SYNC_SCHEMA)) return { ok: false, problem: 'Made by a newer version of Tabmoor. Update Tabmoor on this computer' };
  let packed;
  try {
    if (head.encrypted) {
      if (!passphrase) return { ok: false, problem: 'This file is protected with a passphrase. Set the same passphrase here' };
      const key = await deriveKey(passphrase, fromBase64(head.salt));
      try {
        packed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(head.iv) }, key, fromBase64(head.data)));
      } catch {
        return { ok: false, problem: 'The passphrase does not match the one used on that computer' };
      }
    } else {
      packed = fromBase64(head.payload);
    }
    const inner = JSON.parse(dec.decode(await gunzip(packed)));
    if (!Array.isArray(inner.sessions) || !Array.isArray(inner.tombstones)) return { ok: false, problem: 'The file is damaged' };
    return { ok: true, file: { deviceId: head.deviceId, deviceName: head.deviceName || 'Another computer', writtenAt: head.writtenAt, sessions: inner.sessions, tombstones: inner.tombstones } };
  } catch {
    return { ok: false, problem: 'The file is incomplete or damaged (it may still be syncing)' };
  }
}

// ---- merging (pure) -------------------------------------------------------------

export function mergeTombstones(lists, now = Date.now()) {
  const byId = new Map();
  for (const list of lists) {
    for (const t of list ?? []) {
      if (!t || typeof t.id !== 'string' || !Number.isFinite(t.at)) continue;
      if (now - t.at > TOMBSTONE_DAYS * 86400000) continue;
      if (!byId.has(t.id) || byId.get(t.id).at < t.at) byId.set(t.id, { id: t.id, at: t.at });
    }
  }
  return [...byId.values()];
}

// local: this computer's sessions (auto-saves excluded). remotes: decoded files of other computers.
// Returns the sessions to write locally and what changed. Nothing here touches storage.
export function mergeSync(local, remotes, localTombstones, now = Date.now()) {
  const tombstones = mergeTombstones([localTombstones, ...remotes.map((r) => r.tombstones)], now);
  const dead = new Map(tombstones.map((t) => [t.id, t.at]));
  const byId = new Map(local.map((s) => [s.id, s]));
  const writes = new Map();

  for (const remote of remotes) {
    for (const raw of remote.sessions) {
      const r = normalizeSession(raw, { allowEmpty: true });
      if (!r || r.source === 'auto') continue;
      if (dead.has(r.id) && dead.get(r.id) >= r.updatedAt) continue; // deleted for good somewhere
      const current = writes.get(r.id) ?? byId.get(r.id);
      if (!current || r.updatedAt > current.updatedAt) writes.set(r.id, r);
    }
  }
  // Deleted for good on another computer: here it goes to the trash (updatedAt is left alone so
  // the tombstone keeps winning everywhere).
  const trashed = new Set();
  for (const s of local) {
    if (s.deletedAt == null && dead.has(s.id) && dead.get(s.id) >= s.updatedAt && !writes.has(s.id)) {
      writes.set(s.id, { ...s, deletedAt: now });
      trashed.add(s.id);
    }
  }
  const stats = { added: 0, updated: 0, trashed: trashed.size };
  for (const id of writes.keys()) {
    if (trashed.has(id)) continue;
    if (byId.has(id)) stats.updated += 1;
    else stats.added += 1;
  }
  return { writes: [...writes.values()], tombstones, stats };
}

// ---- running a sync ------------------------------------------------------------

export function fileNameFor(deviceId) {
  return `${FILE_PREFIX}${deviceId}.json`;
}

export async function getDeviceId(store) {
  let id = await store.getMeta('deviceId');
  if (!id) {
    id = newId().slice(0, 8);
    await store.setMeta('deviceId', id);
  }
  return id;
}

async function readText(fileHandle) {
  return (await fileHandle.getFile()).text();
}

async function writeText(dir, name, text) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); // written to a temporary file and swapped in on close
  await w.write(text);
  await w.close();
}

// dir: a FileSystemDirectoryHandle with permission already granted.
export async function syncWithFolder(store, dir, { passphrase = '', deviceName = '', now = Date.now() } = {}) {
  const deviceId = await getDeviceId(store);
  const mine = fileNameFor(deviceId);
  const remotes = [];
  const problems = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file' || !name.startsWith(FILE_PREFIX) || !name.endsWith('.json') || name === mine) continue;
    let text;
    try {
      text = await readText(handle);
    } catch (err) {
      // For example a cloud placeholder that is not downloaded yet, or a file locked while it uploads.
      problems.push({ file: name, problem: `Could not be opened yet (${err?.name ?? 'error'}). It will be tried again at the next sync` });
      continue;
    }
    const decoded = await decodeSyncFile(text, { passphrase });
    if (decoded.ok) remotes.push(decoded.file);
    else problems.push({ file: name, problem: decoded.problem });
  }

  const all = await store.listAllSessions();
  const local = all.filter((s) => s.source !== 'auto');
  const { writes, tombstones, stats } = mergeSync(local, remotes, await store.getMeta('tombstones', []), now);
  if (writes.length) {
    await snapshotBeforeChange(store, now);
    await store.putSessions(writes);
  }
  await store.setMeta('tombstones', tombstones);

  const after = (await store.listAllSessions()).filter((s) => s.source !== 'auto');
  await writeText(dir, mine, await encodeSyncFile({ deviceId, deviceName, sessions: after, tombstones, passphrase, now }));
  const status = {
    at: now,
    ok: problems.length === 0,
    ...stats,
    problems,
    devices: remotes.map((r) => ({ name: r.deviceName, writtenAt: r.writtenAt })),
    schema: SCHEMA_VERSION,
  };
  await store.setMeta('syncStatus', status);
  return status;
}
