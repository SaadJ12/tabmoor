import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeSession,
  makeTab,
  normalizeSession,
  isSavableUrl,
  unwrapLazyUrl,
  needsDirectOpen,
  fingerprint,
  hostOf,
} from '../../src/lib/model.js';

test('isSavableUrl rejects empty, script, data and new-tab pages', () => {
  assert.equal(isSavableUrl('https://example.com/a'), true);
  assert.equal(isSavableUrl('chrome://settings'), true);
  assert.equal(isSavableUrl(''), false);
  assert.equal(isSavableUrl(undefined), false);
  assert.equal(isSavableUrl('javascript:alert(1)'), false);
  assert.equal(isSavableUrl('data:text/html,hi'), false);
  assert.equal(isSavableUrl('chrome://newtab/'), false);
  assert.equal(isSavableUrl('about:blank'), false);
});

test('unwrapLazyUrl returns the real address from a placeholder tab', () => {
  const real = 'https://example.com/path?x=1&y=2';
  const lazy = `chrome-extension://abcd/pages/lazy.html?u=${encodeURIComponent(real)}&t=Hi`;
  assert.equal(unwrapLazyUrl(lazy), real);
  assert.equal(unwrapLazyUrl('https://example.com/'), 'https://example.com/');
  assert.equal(unwrapLazyUrl('chrome-extension://abcd/pages/manager.html'), 'chrome-extension://abcd/pages/manager.html');
});

test('needsDirectOpen is true for anything other than http(s)', () => {
  assert.equal(needsDirectOpen('https://a.com'), false);
  assert.equal(needsDirectOpen('http://a.com'), false);
  assert.equal(needsDirectOpen('chrome://settings'), true);
  assert.equal(needsDirectOpen('file:///c:/a.txt'), true);
});

test('makeSession counts tabs, drops empty windows and names the session', () => {
  const s = makeSession({
    name: '  ',
    windows: [{ tabs: [makeTab({ url: 'https://a.com' }), makeTab({ url: 'https://b.com' })] }, { tabs: [] }],
    now: Date.UTC(2026, 0, 2, 3, 4),
  });
  assert.equal(s.tabCount, 2);
  assert.equal(s.windows.length, 1);
  assert.ok(s.name.length > 0);
  assert.equal(s.deletedAt, null);
});

test('normalizeSession cleans untrusted input and never throws', () => {
  assert.equal(normalizeSession(null), null);
  assert.equal(normalizeSession('x'), null);
  assert.equal(normalizeSession({ windows: [{ tabs: [{ url: 'javascript:1' }] }] }), null);

  const s = normalizeSession({
    id: 'abc',
    name: 'Work',
    windows: [
      {
        tabs: [
          { url: 'https://a.com', title: 5, pinned: 1, groupId: 'g1' },
          { url: 'https://b.com', groupId: 'missing' },
          { url: 123 },
        ],
      },
      'bad',
    ],
    groups: [{ id: 'g1', title: 'Docs', color: 'neon' }, { id: 'g1', title: 'dup' }, null],
  });
  assert.equal(s.id, 'abc');
  assert.equal(s.tabCount, 2);
  assert.equal(s.windows[0].tabs[0].title, '');
  assert.equal(s.windows[0].tabs[0].pinned, true);
  assert.equal(s.windows[0].tabs[0].groupId, 'g1');
  assert.equal(s.windows[0].tabs[1].groupId, null);
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].color, 'grey');
});

test('normalizeSession allows an empty session only when asked', () => {
  const raw = { id: 'e', name: 'Empty', windows: [], deletedAt: 5 };
  assert.equal(normalizeSession(raw), null);
  assert.equal(normalizeSession(raw, { allowEmpty: true }).tabCount, 0);
});

test('fingerprint changes when URLs or their order change', () => {
  const a = [{ tabs: [{ url: 'https://a.com' }, { url: 'https://b.com' }] }];
  const b = [{ tabs: [{ url: 'https://b.com' }, { url: 'https://a.com' }] }];
  assert.notEqual(fingerprint(a), fingerprint(b));
  assert.equal(fingerprint(a), fingerprint(JSON.parse(JSON.stringify(a))));
});

test('hostOf strips www and survives bad input', () => {
  assert.equal(hostOf('https://www.example.com/x'), 'example.com');
  assert.equal(hostOf('not a url'), '');
});
