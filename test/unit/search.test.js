import test from 'node:test';
import assert from 'node:assert/strict';
import { session, tab } from './helpers.js';
import { searchSessions, sortSessions, highlightParts, tokenize } from '../../src/lib/search.js';

const sessions = () => [
  session('Trip planning', [tab('https://maps.example.com/paris', { title: 'Paris map' }), tab('https://hotels.example.com/', { title: 'Café hotels' })], { now: 100 }),
  session('Work', [tab('https://docs.example.com/q3', { title: 'Q3 plan' })], { now: 300 }),
  session('Misc', [tab('https://news.example.com/', { title: 'News' }), tab('https://a.com/', { title: 'a' }), tab('https://b.com/', { title: 'b' })], { now: 200 }),
];

test('empty query returns every session unfiltered', () => {
  const r = searchSessions(sessions(), '  ');
  assert.equal(r.length, 3);
  assert.equal(r[0].matches, null);
});

test('matches titles and urls, requires every word, ignores case and accents', () => {
  const all = sessions();
  assert.equal(searchSessions(all, 'paris').length, 1);
  assert.equal(searchSessions(all, 'CAFE').length, 1);
  assert.equal(searchSessions(all, 'example.com/q3').length, 1);
  assert.equal(searchSessions(all, 'plan work').length, 1); // words may come from title and session name
  assert.equal(searchSessions(all, 'paris work').length, 0);
});

test('returns only the matching tabs of a session', () => {
  const r = searchSessions(sessions(), 'example.com');
  const trip = r.find((x) => x.session.name === 'Trip planning');
  assert.equal(trip.matches.length, 2);
  const misc = r.find((x) => x.session.name === 'Misc');
  assert.equal(misc.matches.length, 1);
});

test('sorting options', () => {
  const s = sessions();
  assert.deepEqual(sortSessions(s, 'newest').map((x) => x.name), ['Work', 'Misc', 'Trip planning']);
  assert.deepEqual(sortSessions(s, 'oldest').map((x) => x.name), ['Trip planning', 'Misc', 'Work']);
  assert.deepEqual(sortSessions(s, 'name').map((x) => x.name), ['Misc', 'Trip planning', 'Work']);
  assert.deepEqual(sortSessions(s, 'mostTabs').map((x) => x.name)[0], 'Misc');
  s[0].lastOpenedAt = 5000;
  assert.equal(sortSessions(s, 'recentlyOpened')[0].name, 'Trip planning');
  assert.equal(sortSessions(s, 'bogus')[0].name, 'Work');
});

test('highlightParts marks every search word', () => {
  const parts = highlightParts('Paris map of Paris', 'paris');
  assert.deepEqual(parts, [
    { text: 'Paris', hit: true },
    { text: ' map of ', hit: false },
    { text: 'Paris', hit: true },
  ]);
  assert.deepEqual(highlightParts('abc', ''), [{ text: 'abc', hit: false }]);
});

test('tokenize drops accents and extra whitespace', () => {
  assert.deepEqual(tokenize('  Café   Plan '), ['cafe', 'plan']);
});
