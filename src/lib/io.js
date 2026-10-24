// Import and export. Formats:
//   json       - this app's own format (lossless: windows, groups, pinned state)
//   text       - OneTab-style export: "url | title" per line, a blank line between groups
//   bookmarks  - the Netscape bookmarks HTML file that every browser reads and writes
//   markdown   - export only
// parseImport detects the format from the content. It never throws on bad input.
import { makeSession, makeTab, normalizeSession, isSavableUrl, defaultSessionName, SCHEMA_VERSION } from './model.js';
import { BACKUP_APP_ID } from './backup.js';

// ---- export ------------------------------------------------------------------

export function exportJson(sessions, now = Date.now()) {
  return JSON.stringify({ app: BACKUP_APP_ID, schema: SCHEMA_VERSION, exportedAt: now, sessions }, null, 2);
}

function allTabs(session) {
  return session.windows.flatMap((w) => w.tabs);
}

export function exportText(sessions) {
  return sessions
    .map((s) =>
      allTabs(s)
        .map((t) => (t.title ? `${t.url} | ${t.title.replace(/\s+/g, ' ')}` : t.url))
        .join('\n'),
    )
    .join('\n\n');
}

export function exportMarkdown(sessions) {
  return sessions
    .map((s) => {
      const lines = allTabs(s).map((t) => `- [${(t.title || t.url).replace(/([\[\]])/g, '\\$1')}](${t.url})`);
      return `## ${s.name}\n\n${lines.join('\n')}`;
    })
    .join('\n\n');
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function exportBookmarksHtml(sessions, now = Date.now()) {
  const sec = Math.floor(now / 1000);
  const body = sessions
    .map((s) => {
      const links = allTabs(s)
        .map((t) => `        <DT><A HREF="${escapeHtml(t.url)}" ADD_DATE="${sec}">${escapeHtml(t.title || t.url)}</A>`)
        .join('\n');
      return `    <DT><H3 ADD_DATE="${sec}">${escapeHtml(s.name)}</H3>\n    <DL><p>\n${links}\n    </DL><p>`;
    })
    .join('\n');
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${body}\n</DL><p>\n`;
}

// ---- import ------------------------------------------------------------------

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

function stripTags(text) {
  return text.replace(/<[^>]*>/g, '');
}

function sessionFromTabs(name, tabs, now) {
  return makeSession({ name, windows: [{ tabs }], source: 'import', now });
}

function parseJson(text, now) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : Array.isArray(data?.sessions) ? data.sessions : null;
  if (!list) return null;
  // Imported sessions count as new changes (they may reuse ids from an earlier export).
  const sessions = list.map((s) => normalizeSession(s, { now, source: 'import', allowEmpty: false })).filter(Boolean).map((s) => ({ ...s, updatedAt: now }));
  const dropped = list.length - sessions.length;
  return { format: 'json', sessions, warnings: dropped ? [`${dropped} session(s) had no usable tabs and were skipped`] : [] };
}

function parseText(text, now) {
  const groups = [];
  let current = [];
  let skipped = 0;
  const flush = () => {
    if (current.length) groups.push(current);
    current = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    const sep = line.indexOf(' | ');
    const url = (sep === -1 ? line : line.slice(0, sep)).trim();
    const title = sep === -1 ? '' : line.slice(sep + 3).trim();
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || !isSavableUrl(url)) {
      skipped += 1;
      continue;
    }
    current.push(makeTab({ url, title }));
  }
  flush();
  const base = defaultSessionName(now);
  const sessions = groups.map((tabs, i) =>
    sessionFromTabs(groups.length === 1 ? `Imported ${base}` : `Imported ${base} (${i + 1})`, tabs, now),
  );
  return { format: 'text', sessions, warnings: skipped ? [`${skipped} line(s) were not web addresses and were skipped`] : [] };
}

function parseBookmarks(html, now) {
  const token = /<DL[^>]*>|<\/DL>|<H3[^>]*>([\s\S]*?)<\/H3>|<A\s[^>]*?HREF\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/A>/gi;
  const stack = []; // folder names for each open <DL>
  let pendingFolder = null;
  const buckets = new Map(); // folder path -> tabs
  let skipped = 0;
  let match;
  while ((match = token.exec(html))) {
    const m = match[0].toLowerCase();
    if (m.startsWith('<h3')) {
      pendingFolder = decodeEntities(stripTags(match[1])).trim();
    } else if (m.startsWith('<dl')) {
      stack.push(pendingFolder);
      pendingFolder = null;
    } else if (m.startsWith('</dl')) {
      stack.pop();
    } else {
      const url = decodeEntities(match[2]).trim();
      if (!isSavableUrl(url)) {
        skipped += 1;
        continue;
      }
      const path = stack.filter(Boolean).join(' / ') || 'Imported bookmarks';
      if (!buckets.has(path)) buckets.set(path, []);
      buckets.get(path).push(makeTab({ url, title: decodeEntities(stripTags(match[3])).trim() }));
    }
  }
  const sessions = [...buckets].map(([name, tabs]) => sessionFromTabs(name, tabs, now));
  return { format: 'bookmarks', sessions, warnings: skipped ? [`${skipped} link(s) were skipped`] : [] };
}

export function parseImport(text, { now = Date.now() } = {}) {
  const empty = (warning) => ({ format: 'unknown', sessions: [], warnings: [warning] });
  if (typeof text !== 'string' || !text.trim()) return empty('The file is empty');
  const trimmed = text.trim().replace(/^﻿/, '');
  try {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = parseJson(trimmed, now);
      return parsed ?? empty('This JSON file is not a list of sessions');
    }
    if (/<DT>|<A\s+HREF|<!DOCTYPE NETSCAPE/i.test(trimmed)) return parseBookmarks(trimmed, now);
    const parsed = parseText(trimmed, now);
    return parsed.sessions.length ? parsed : empty('No web addresses were found in this file');
  } catch (err) {
    return empty(`The file could not be read: ${err.message}`);
  }
}
