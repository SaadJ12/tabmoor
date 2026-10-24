// Data model for sessions, plus pure helpers. Nothing here touches browser APIs.
//
// Session = { id, name, source, createdAt, updatedAt, lastOpenedAt, deletedAt, tabCount, windows, groups,
//             tags, color, note, workspace }
//   windows = [{ tabs: [Tab] }]
//   Tab     = { id, url, title, pinned, active, groupId }
//   groups  = [{ id, title, color, collapsed }]

export const SCHEMA_VERSION = 1;

export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

export const SOURCES = ['manual', 'auto', 'import'];

export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 30;
export const MAX_NOTE_LENGTH = 2000;

// Tags: trimmed, single-spaced, no duplicates (ignoring case), at most MAX_TAGS.
export function cleanTags(raw) {
  const out = [];
  const seen = new Set();
  for (const t of Array.isArray(raw) ? raw : []) {
    if (typeof t !== 'string') continue;
    const tag = t.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function cleanColor(raw) {
  return GROUP_COLORS.includes(raw) ? raw : null;
}

export function cleanNote(raw) {
  return typeof raw === 'string' ? raw.slice(0, MAX_NOTE_LENGTH) : '';
}

export function newId() {
  return globalThis.crypto.randomUUID();
}

// A tab restored lazily is an extension page that wraps the real address.
// Capture must unwrap it so saved sessions always hold the real URL.
const LAZY_PATH = '/pages/lazy.html';

export function unwrapLazyUrl(url) {
  if (typeof url !== 'string' || !url.includes(LAZY_PATH)) return url;
  try {
    const u = new URL(url);
    if (!u.pathname.endsWith(LAZY_PATH)) return url;
    return u.searchParams.get('u') || url;
  } catch {
    return url;
  }
}

const SCHEMES_NEVER_SAVED = ['javascript:', 'data:', 'blob:'];

export function isSavableUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  const lower = url.toLowerCase();
  if (SCHEMES_NEVER_SAVED.some((s) => lower.startsWith(s))) return false;
  if (lower === 'chrome://newtab/' || lower === 'chrome://newtab' || lower === 'edge://newtab/') return false;
  if (lower === 'about:blank' || lower === 'about:newtab') return false;
  return true;
}

// URLs an extension page cannot navigate to with location.replace().
export function needsDirectOpen(url) {
  return !/^https?:\/\//i.test(url);
}

export function makeTab({ url, title = '', pinned = false, active = false, groupId = null }) {
  return {
    id: newId(),
    url,
    title: typeof title === 'string' ? title.slice(0, 500) : '',
    pinned: Boolean(pinned),
    active: Boolean(active),
    groupId: groupId ?? null,
  };
}

export function countTabs(windows) {
  return windows.reduce((n, w) => n + w.tabs.length, 0);
}

export function defaultSessionName(now = Date.now(), locale = undefined) {
  const d = new Date(now);
  const date = d.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
}

export function makeSession({ name, windows, groups = [], source = 'manual', now = Date.now(), workspace = false }) {
  const cleanWindows = windows.map((w) => ({ tabs: w.tabs.map((t) => ({ ...t })) })).filter((w) => w.tabs.length > 0);
  return {
    id: newId(),
    name: name && name.trim() ? name.trim().slice(0, 200) : defaultSessionName(now),
    source,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: null,
    deletedAt: null,
    tabCount: countTabs(cleanWindows),
    windows: cleanWindows,
    groups: groups.map((g) => ({ ...g })),
    tags: [],
    color: null,
    note: '',
    workspace: Boolean(workspace),
  };
}

// Validates untrusted data (an import file or a stored record) and returns a clean session,
// or null if nothing usable is in it. Never throws.
// allowEmpty is for records read back from our own storage and backups, where a session can
// legitimately have lost its last tab; imports from files must contain at least one tab.
export function normalizeSession(raw, { now = Date.now(), source, allowEmpty = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const groupIds = new Set();
  const groups = [];
  for (const g of Array.isArray(raw.groups) ? raw.groups : []) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string' || groupIds.has(g.id)) continue;
    groupIds.add(g.id);
    groups.push({
      id: g.id,
      title: typeof g.title === 'string' ? g.title.slice(0, 200) : '',
      color: GROUP_COLORS.includes(g.color) ? g.color : 'grey',
      collapsed: Boolean(g.collapsed),
    });
  }
  const windows = [];
  for (const w of Array.isArray(raw.windows) ? raw.windows : []) {
    const tabs = [];
    for (const t of Array.isArray(w?.tabs) ? w.tabs : []) {
      if (!t || typeof t.url !== 'string' || !isSavableUrl(t.url)) continue;
      tabs.push({
        id: typeof t.id === 'string' && t.id ? t.id : newId(),
        url: t.url,
        title: typeof t.title === 'string' ? t.title.slice(0, 500) : '',
        pinned: Boolean(t.pinned),
        active: Boolean(t.active),
        groupId: typeof t.groupId === 'string' && groupIds.has(t.groupId) ? t.groupId : null,
      });
    }
    if (tabs.length) windows.push({ tabs });
  }
  if (!windows.length && !allowEmpty) return null;
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newId(),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 200) : defaultSessionName(createdAt),
    source: source ?? (SOURCES.includes(raw.source) ? raw.source : 'import'),
    createdAt,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
    lastOpenedAt: Number.isFinite(raw.lastOpenedAt) ? raw.lastOpenedAt : null,
    deletedAt: Number.isFinite(raw.deletedAt) ? raw.deletedAt : null,
    tabCount: countTabs(windows),
    windows,
    groups,
    tags: cleanTags(raw.tags),
    color: cleanColor(raw.color),
    note: cleanNote(raw.note),
    workspace: raw.workspace === true,
  };
}

// A stable string for "did the set of open tabs change?". Order matters within a window.
export function fingerprint(windows) {
  return windows.map((w) => w.tabs.map((t) => t.url).join('\n')).join('\n--\n');
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
