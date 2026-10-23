import test from 'node:test';
import assert from 'node:assert/strict';
import { session } from './helpers.js';
import { exportJson, exportText, exportMarkdown, exportBookmarksHtml, parseImport } from '../../src/lib/io.js';
import { makeSession, makeTab } from '../../src/lib/model.js';

const sample = () => [
  makeSession({
    name: 'Reading & more',
    windows: [
      {
        tabs: [
          makeTab({ url: 'https://a.com/?x=1&y=2', title: 'Tom & "Jerry" <b>', pinned: true, groupId: 'g1' }),
          makeTab({ url: 'https://b.com/', title: 'B | with pipe' }),
        ],
      },
    ],
    groups: [{ id: 'g1', title: 'G', color: 'red', collapsed: false }],
  }),
  session('Second', ['https://c.com/']),
];

test('native JSON round trip is lossless', () => {
  const original = sample();
  const parsed = parseImport(exportJson(original));
  assert.equal(parsed.format, 'json');
  assert.equal(parsed.sessions.length, 2);
  const [a] = parsed.sessions;
  assert.equal(a.name, 'Reading & more');
  assert.equal(a.windows[0].tabs[0].pinned, true);
  assert.equal(a.windows[0].tabs[0].groupId, 'g1');
  assert.equal(a.groups[0].color, 'red');
  assert.equal(a.source, 'import');
});

test('OneTab-style text round trip keeps urls and titles, one session per group', () => {
  const text = exportText(sample());
  const parsed = parseImport(text, { now: Date.UTC(2026, 5, 1) });
  assert.equal(parsed.format, 'text');
  assert.equal(parsed.sessions.length, 2);
  assert.equal(parsed.sessions[0].windows[0].tabs[1].title, 'B | with pipe');
  assert.equal(parsed.sessions[0].windows[0].tabs[0].url, 'https://a.com/?x=1&y=2');
});

test('plain URL list imports as a single session and reports skipped lines', () => {
  const parsed = parseImport('https://a.com\nhttps://b.com\nnot a url\njavascript:alert(1)\n');
  assert.equal(parsed.sessions.length, 1);
  assert.equal(parsed.sessions[0].tabCount, 2);
  assert.match(parsed.warnings[0], /2 line/);
});

test('bookmarks HTML round trip keeps folder names and decodes entities', () => {
  const html = exportBookmarksHtml(sample());
  const parsed = parseImport(html);
  assert.equal(parsed.format, 'bookmarks');
  assert.equal(parsed.sessions.length, 2);
  const first = parsed.sessions.find((s) => s.name === 'Reading & more');
  assert.equal(first.windows[0].tabs[0].title, 'Tom & "Jerry" <b>');
  assert.equal(first.windows[0].tabs[0].url, 'https://a.com/?x=1&y=2');
});

test('bookmarks HTML with nested folders names sessions by path', () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Work</H3>
  <DL><p>
    <DT><H3>Docs</H3>
    <DL><p>
      <DT><A HREF="https://docs.example.com/">Docs home</A>
    </DL><p>
    <DT><A HREF="https://work.example.com/">Work home</A>
  </DL><p>
  <DT><A HREF="https://loose.example.com/">Loose</A>
</DL><p>`;
  const parsed = parseImport(html);
  const names = parsed.sessions.map((s) => s.name).sort();
  assert.deepEqual(names, ['Imported bookmarks', 'Work', 'Work / Docs']);
});

test('bad input never throws and explains itself', () => {
  for (const bad of ['', '   ', '{not json', '[1,2,3]', '{"sessions":"x"}', 'hello world']) {
    const r = parseImport(bad);
    assert.deepEqual(r.sessions, []);
    assert.ok(r.warnings.length > 0, `warning for ${JSON.stringify(bad)}`);
  }
});

test('JSON sessions without usable tabs are skipped with a warning', () => {
  const parsed = parseImport(JSON.stringify({ sessions: [{ name: 'x', windows: [{ tabs: [{ url: 'javascript:1' }] }] }, { name: 'ok', windows: [{ tabs: [{ url: 'https://ok.com' }] }] }] }));
  assert.equal(parsed.sessions.length, 1);
  assert.match(parsed.warnings[0], /1 session/);
});

test('markdown export escapes brackets and lists every tab', () => {
  const md = exportMarkdown(sample());
  assert.match(md, /^## Reading & more/);
  assert.match(md, /\[Tom & "Jerry" <b>\]\(https:\/\/a\.com\/\?x=1&y=2\)/);
  assert.match(md, /## Second/);
});
