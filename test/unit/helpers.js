import 'fake-indexeddb/auto';
import { openStore } from '../../src/lib/storage.js';
import { makeSession, makeTab } from '../../src/lib/model.js';

let counter = 0;

export async function freshStore() {
  counter += 1;
  return openStore({ name: `test-db-${counter}-${Math.random().toString(36).slice(2)}` });
}

export function tab(url, extra = {}) {
  return makeTab({ url, title: extra.title ?? url, ...extra });
}

export function session(name, urls, extra = {}) {
  const tabs = urls.map((u) => (typeof u === 'string' ? tab(u) : u));
  return makeSession({ name, windows: [{ tabs }], ...extra });
}
