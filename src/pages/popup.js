import { searchSessions, sortSessions, highlightParts } from '../lib/search.js';
import { onChanged } from '../lib/channel.js';
import { getStore, h, favicon, relativeTime, plural, applyTheme } from './common.js';

const listEl = document.getElementById('list');
const searchEl = document.getElementById('search');
const statusEl = document.getElementById('status');
let store;
let sessions = [];

function markNodes(text, query) {
  return highlightParts(text, query).map((p) => (p.hit ? h('mark', {}, p.text) : p.text));
}

async function restore(sessionId, tabIds) {
  const response = await chrome.runtime.sendMessage({ type: 'restore-session', sessionId, tabIds, target: tabIds ? 'current-window' : 'new-window' });
  if (!response?.ok) throw new Error(response?.error ?? 'Restore failed');
  return response.result;
}

function renderSessions() {
  listEl.replaceChildren();
  const recent = sortSessions(sessions, 'newest').slice(0, 6);
  if (!recent.length) {
    listEl.append(h('div', { class: 'empty' }, 'No saved sessions yet. Use “Save this window” to keep your open tabs safe.'));
    return;
  }
  for (const s of recent) {
    listEl.append(
      h(
        'div',
        { class: 'row' },
        h('div', { class: 'info' }, h('div', { class: 'name', title: s.name }, s.name), h('div', { class: 'meta' }, `${plural(s.tabCount, 'tab')} · ${relativeTime(s.createdAt)}`)),
        h(
          'button',
          {
            class: 'primary',
            'aria-label': `Restore ${s.name}`,
            onclick: async (event) => {
              event.currentTarget.disabled = true;
              try {
                await restore(s.id);
                window.close();
              } catch (err) {
                statusEl.textContent = err.message;
                statusEl.className = 'bad';
              }
            },
          },
          'Restore',
        ),
      ),
    );
  }
}

function renderSearch(query) {
  listEl.replaceChildren();
  const hits = searchSessions(sessions, query);
  const rows = hits.flatMap(({ session, matches }) => matches.map((m) => ({ session, ...m }))).slice(0, 40);
  if (!rows.length) {
    listEl.append(h('div', { class: 'empty' }, 'Nothing matches that search.'));
    return;
  }
  for (const r of rows) {
    listEl.append(
      h(
        'div',
        {
          class: 'row tab-hit',
          role: 'button',
          tabindex: 0,
          title: r.tab.url,
          onclick: async () => {
            await chrome.tabs.create({ url: r.tab.url });
            window.close();
          },
          onkeydown: (event) => {
            if (event.key === 'Enter') event.currentTarget.click();
          },
        },
        favicon(r.tab.url),
        h('div', { class: 'info' }, h('div', { class: 'name' }, markNodes(r.tab.title || r.tab.url, query)), h('div', { class: 'meta' }, `${r.session.name} · ${r.tab.url}`)),
      ),
    );
  }
}

async function renderStatus() {
  const last = await store.getMeta('lastBackup');
  const error = await store.getMeta('backupError');
  statusEl.className = 'muted';
  if (error) {
    statusEl.className = 'bad';
    statusEl.textContent = `The last backup failed: ${error.message}. Open the manager to check.`;
  } else if (last) {
    statusEl.textContent = `Last backup ${relativeTime(last.at)}. Everything stays on this device.`;
  } else {
    statusEl.textContent = 'No backup yet. One is made automatically once you have saved sessions.';
  }
}

async function refresh() {
  sessions = (await store.listSessions()).filter((s) => s.source !== 'auto'); // auto-saves would repeat every tab
  if (searchEl.value.trim()) renderSearch(searchEl.value);
  else renderSessions();
  await renderStatus();
}

async function save(scope, closeAfter) {
  const win = await chrome.windows.getCurrent();
  const response = await chrome.runtime.sendMessage({ type: 'save-tabs', scope, windowId: scope === 'window' ? win.id : undefined, closeAfter });
  if (!response?.ok) {
    statusEl.className = 'bad';
    statusEl.textContent = `Could not save: ${response?.error ?? 'no response from the background worker'}`;
    return;
  }
  if (!response.saved) {
    statusEl.textContent = 'There were no savable tabs to save.';
    return;
  }
  statusEl.className = 'muted';
  statusEl.textContent = `Saved ${plural(response.saved.tabCount, 'tab')} as “${response.saved.name}”.`;
  await refresh();
}

async function init() {
  store = await getStore();
  applyTheme((await store.getSettings()).theme);

  document.getElementById('save-window').addEventListener('click', () => save('window', false));
  document.getElementById('save-all').addEventListener('click', () => save('all', false));
  document.getElementById('save-close').addEventListener('click', async () => {
    await save('window', true);
    window.close();
  });
  document.getElementById('open-manager').addEventListener('click', async () => {
    await chrome.tabs.create({ url: chrome.runtime.getURL('pages/manager.html') });
    window.close();
  });
  searchEl.addEventListener('input', () => {
    if (searchEl.value.trim()) renderSearch(searchEl.value);
    else renderSessions();
  });
  onChanged(refresh);
  await refresh();
}

init().catch((err) => {
  listEl.replaceChildren(h('div', { class: 'empty' }, `Something went wrong: ${err.message}`));
});
