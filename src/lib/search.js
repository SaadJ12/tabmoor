// Search and sorting over sessions. Pure functions over plain data.

export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

export function tokenize(query) {
  return normalizeText(query).split(/\s+/).filter(Boolean);
}

// A tab matches when every search word appears somewhere in its title, address, or its session's
// name, tags or note. Returns sessions that have at least one matching tab, each with the matching tabs.
export function searchSessions(sessions, query) {
  const tokens = tokenize(query);
  if (!tokens.length) return sessions.map((session) => ({ session, matches: null }));
  const out = [];
  for (const session of sessions) {
    const name = normalizeText(`${session.name} ${(session.tags ?? []).join(' ')} ${session.note ?? ''}`);
    const matches = [];
    session.windows.forEach((w, windowIndex) => {
      w.tabs.forEach((tab, tabIndex) => {
        const hay = `${name} ${normalizeText(tab.title)} ${normalizeText(tab.url)}`;
        if (tokens.every((tok) => hay.includes(tok))) matches.push({ windowIndex, tabIndex, tab });
      });
    });
    if (matches.length) out.push({ session, matches });
  }
  return out;
}

export const SORTS = {
  newest: (a, b) => b.createdAt - a.createdAt,
  oldest: (a, b) => a.createdAt - b.createdAt,
  recentlyOpened: (a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) || b.createdAt - a.createdAt,
  recentlyEdited: (a, b) => b.updatedAt - a.updatedAt,
  name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  mostTabs: (a, b) => b.tabCount - a.tabCount || b.createdAt - a.createdAt,
};

export function sortSessions(sessions, key = 'newest') {
  const cmp = SORTS[key] ?? SORTS.newest;
  return [...sessions].sort(cmp);
}

// Highlight helper for the UI: splits text into [{ text, hit }] around the search words.
export function highlightParts(text, query) {
  const tokens = tokenize(query);
  const source = String(text ?? '');
  if (!tokens.length || !source) return [{ text: source, hit: false }];
  const lower = normalizeText(source);
  // normalizeText can change length for decomposed characters; fall back to no highlight then.
  if (lower.length !== source.length) return [{ text: source, hit: false }];
  const marks = new Array(source.length).fill(false);
  for (const tok of tokens) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(tok, from);
      if (at === -1) break;
      for (let i = at; i < at + tok.length; i++) marks[i] = true;
      from = at + tok.length;
    }
  }
  const parts = [];
  for (let i = 0; i < source.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += source[i];
    else parts.push({ text: source[i], hit: marks[i] });
  }
  return parts;
}

// Every tag in use, most used first, then alphabetical.
export function allTags(sessions) {
  const counts = new Map();
  for (const s of sessions) {
    for (const t of s.tags ?? []) {
      const key = t.toLowerCase();
      const entry = counts.get(key) ?? { tag: t, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).map((e) => e.tag);
}

export function filterByTag(sessions, tag) {
  if (!tag) return sessions;
  const key = tag.toLowerCase();
  return sessions.filter((s) => (s.tags ?? []).some((t) => t.toLowerCase() === key));
}
