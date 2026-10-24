import { saveOpenTabs } from '../lib/capture.js';
import { searchSessions, sortSessions, highlightParts, allTags, filterByTag } from '../lib/search.js';
import { exportJson, exportText, exportMarkdown, exportBookmarksHtml, parseImport } from '../lib/io.js';
import { createSnapshot, readSnapshotPayload, restoreSnapshot, verifySnapshot, snapshotBeforeChange, pruneSnapshots } from '../lib/backup.js';
import { updateDetails, renameSession, deleteSession, removeTab, undoRemoveTab, insertTab, moveTab, dedupeSession, keepAutosave, replaceWithCaptured, revertReplace } from '../lib/actions.js';
import { captureWindows } from '../lib/capture.js';
import { notifyChanged, onChanged } from '../lib/channel.js';
import { createWorkspace, setWorkspaceFlag, getActiveWorkspace } from '../lib/workspaces.js';
import { LINKS } from '../lib/links.js';
import { isSavableUrl, GROUP_COLORS, MAX_TAGS } from '../lib/model.js';
import { h, getStore, favicon, relativeTime, formatDateTime, formatBytes, plural, toast, downloadText, applyTheme } from './common.js';

const DRAG_TYPE = 'application/x-tabmoor';
const MAX_ROWS = 200; // tab rows shown per session before "Show all"
const SEARCH_ROW_BUDGET = 300; // tab rows drawn across all sessions while searching
const VIEWS = ['sessions', 'workspaces', 'autosaves', 'trash', 'backups', 'settings'];
const REASONS = {
  scheduled: 'Scheduled backup',
  'before-change': 'Before a change',
  'before-restore': 'Before a restore',
  manual: 'Made by you',
};

const state = {
  view: 'sessions',
  sessions: [],
  workspaces: [],
  activeWorkspace: null,
  autosaves: [],
  trash: [],
  snapshots: [],
  settings: {},
  meta: {},
  query: '',
  tag: '',
  editing: null, // id of the session whose tags/colour/note editor is open
  sort: 'newest',
  expanded: new Set(),
  showAll: new Set(),
  openTabs: [],
  saved: new Set(),
  panel: false,
};

let store;
const $ = (id) => document.getElementById(id);
const viewEl = $('view');

// ---- loading -----------------------------------------------------------------

async function load() {
  const all = await store.listAllSessions();
  state.sessions = all.filter((s) => s.deletedAt == null && s.source !== 'auto' && !s.workspace);
  state.workspaces = all.filter((s) => s.deletedAt == null && s.source !== 'auto' && s.workspace);
  state.activeWorkspace = await getActiveWorkspace(store);
  state.autosaves = all.filter((s) => s.deletedAt == null && s.source === 'auto');
  state.trash = all.filter((s) => s.deletedAt != null);
  state.snapshots = await store.listSnapshots();
  state.settings = await store.getSettings();
  state.meta = {
    lastBackup: await store.getMeta('lastBackup'),
    backupError: await store.getMeta('backupError'),
    lastError: await store.getMeta('lastError'),
    syncFolder: await store.getMeta('syncFolder'),
    syncStatus: await store.getMeta('syncStatus'),
    deviceName: (await store.getMeta('deviceName')) ?? '',
    hasPassphrase: Boolean(await store.getMeta('syncPassphrase')),
  };
  state.saved = new Set(all.filter((s) => s.deletedAt == null && s.source !== 'auto').flatMap((s) => s.windows.flatMap((w) => w.tabs.map((t) => t.url))));
  applyTheme(state.settings.theme);
}

async function refresh() {
  const scroll = window.scrollY;
  await load();
  await loadOpenTabs();
  render();
  window.scrollTo(0, scroll);
}

async function loadOpenTabs() {
  try {
    const self = chrome.runtime.getURL('');
    const tabs = await chrome.tabs.query({ currentWindow: true });
    state.openTabs = tabs.filter((t) => t.url && isSavableUrl(t.url) && !t.url.startsWith(self));
  } catch {
    state.openTabs = [];
  }
}

// Runs an action, shows any error, and refreshes the page afterwards.
async function act(fn, { quiet = false } = {}) {
  try {
    const result = await fn();
    notifyChanged();
    await refresh();
    return result;
  } catch (err) {
    console.error(err);
    if (!quiet) toast(`Something went wrong: ${err.message}`, { timeout: 9000 });
    await refresh().catch(() => {});
    return undefined;
  }
}

function slug(text) {
  return (text || 'sessions').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'sessions';
}

// ---- small UI pieces ---------------------------------------------------------

function mark(text, query) {
  return highlightParts(text, query).map((p) => (p.hit ? h('mark', {}, p.text) : p.text));
}

function confirmButton(label, confirmLabel, onConfirm, cls = '') {
  let timer;
  const btn = h('button', { class: cls });
  const reset = () => {
    btn.textContent = label;
    btn.dataset.armed = '';
  };
  btn.addEventListener('click', async () => {
    if (btn.dataset.armed) {
      clearTimeout(timer);
      reset();
      await onConfirm();
    } else {
      btn.dataset.armed = '1';
      btn.textContent = confirmLabel;
      timer = setTimeout(reset, 4000);
    }
  });
  reset();
  return btn;
}

function menu(label, items, ariaLabel) {
  const details = h('details', { class: 'menu' });
  const list = h('div', { class: 'menu-list' });
  for (const item of items) {
    if (item === 'sep') {
      list.append(h('hr'));
      continue;
    }
    list.append(
      h(
        'button',
        {
          class: item.danger ? 'danger' : '',
          onclick: async () => {
            details.open = false;
            await item.onclick();
          },
        },
        item.label,
      ),
    );
  }
  details.append(h('summary', { 'aria-label': ariaLabel ?? label }, label), list);
  return details;
}

// ---- restore -----------------------------------------------------------------

async function restore(session, options = {}) {
  const count = options.tabIds ? options.tabIds.length : session.tabCount;
  const dismiss = toast(`Restoring ${plural(count, 'tab')}…`, { timeout: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: 'restore-session', sessionId: session.id, ...options });
    if (!response?.ok) throw new Error(response?.error ?? 'No response from the background worker');
    const { failures } = response.result;
    dismiss();
    toast(failures.length ? `Opened what we could; ${plural(failures.length, 'tab')} could not be opened.` : `Restored ${plural(response.result.tabs, 'tab')}.`);
  } catch (err) {
    dismiss();
    toast(`Restore failed: ${err.message}`, { timeout: 9000 });
  }
  await refresh();
}

async function switchTo(workspace) {
  const dismiss = toast(`Switching to “${workspace.name}”…`, { timeout: 0 });
  try {
    const response = await chrome.runtime.sendMessage({ type: 'switch-workspace', workspaceId: workspace.id });
    if (!response?.ok) throw new Error(response?.error ?? 'No response from the background worker');
    const r = response.result;
    dismiss();
    const saved = r.saved
      ? `Saved “${r.saved.name}” (${plural(r.saved.tabCount, 'tab')}) and closed ${plural(r.closed, 'tab')}. `
      : r.leftOpen
        ? `Your other windows were left open and not saved into “${r.leftOpen}”: after a browser restart Tabmoor cannot tell which windows belonged to it. `
        : '';
    const opts = r.previousId ? { actionLabel: 'Switch back', onAction: () => switchTo({ id: r.previousId, name: r.saved.name }), timeout: 10000 } : { timeout: 8000 };
    toast(`${saved}Opened “${workspace.name}”.${r.failures ? ` ${plural(r.failures, 'tab')} could not be opened.` : ''}`, r.leftOpen ? { timeout: 14000 } : opts);
  } catch (err) {
    dismiss();
    toast(`Switch failed: ${err.message}`, { timeout: 10000 });
  }
  await refresh().catch(() => {});
}

// ---- drag and drop -----------------------------------------------------------

function readPayload(event) {
  try {
    return JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
  } catch {
    return null;
  }
}

const hasPayload = (event) => Array.from(event.dataTransfer?.types ?? []).includes(DRAG_TYPE);

async function applyDrop(payload, toSessionId, beforeTabId) {
  await act(async () => {
    if (payload.kind === 'tab') {
      const res = await moveTab(store, { fromSessionId: payload.sessionId, tabId: payload.tabId, toSessionId, beforeTabId });
      if (res) {
        const source = payload.sessionId === toSessionId ? null : await store.getSession(payload.sessionId);
        if (source?.deletedAt != null) toast('Tab moved. The session it came from is now empty, so it was moved to the trash.');
        else toast(payload.sessionId === toSessionId ? 'Tab moved.' : 'Tab moved to the other session.');
      }
    } else if (payload.kind === 'open-tab') {
      await snapshotBeforeChange(store);
      const res = await insertTab(store, toSessionId, { url: payload.url, title: payload.title }, { beforeTabId });
      if (res) toast('Tab added to the session.');
    }
  });
}

// ---- session cards -----------------------------------------------------------

function startRename(session, nameEl) {
  const input = h('input', { class: 'rename', type: 'text', value: session.name, 'aria-label': 'Session name', maxlength: 200 });
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (save && value && value !== session.name) await act(() => renameSession(store, session.id, value));
    else input.replaceWith(nameEl);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  nameEl.replaceWith(input);
  input.focus();
  input.select();
}

function tabRow(session, tab, nextId, inGroup, query, editable) {
  const row = h('div', { class: `tab${inGroup ? ' in-group' : ''}`, draggable: editable ? 'true' : null, dataset: { tabId: tab.id, nextId: nextId ?? '' } });
  row.append(favicon(tab.url));
  if (tab.pinned) row.append(h('span', { class: 'pin', title: 'Pinned' }, '📌'));
  row.append(
    h('button', { class: 'title', title: `Open ${tab.url}`, onclick: () => restore(session, { tabIds: [tab.id], target: 'current-window', lazy: false }) }, mark(tab.title || tab.url, query)),
    h('span', { class: 'url', title: tab.url }, mark(tab.url, query)),
  );
  if (editable) {
    row.append(
      h(
        'button',
        {
          class: 'remove ghost',
          'aria-label': `Remove ${tab.title || tab.url} from this session`,
          title: 'Remove from this session',
          onclick: async () => {
            const removed = await act(() => removeTab(store, session.id, tab.id));
            if (removed) {
              toast('Tab removed.', { actionLabel: 'Undo', onAction: () => act(() => undoRemoveTab(store, session.id, removed)) });
            }
          },
        },
        '✕',
      ),
    );
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'tab', sessionId: session.id, tabId: tab.id }));
      e.dataTransfer.setData('text/plain', tab.url);
      e.dataTransfer.effectAllowed = 'move';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    const clear = () => row.classList.remove('drop-before', 'drop-after');
    const isBefore = (e) => e.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2;
    row.addEventListener('dragover', (e) => {
      if (!hasPayload(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const before = isBefore(e);
      row.classList.toggle('drop-before', before);
      row.classList.toggle('drop-after', !before);
    });
    row.addEventListener('dragleave', clear);
    row.addEventListener('drop', (e) => {
      const payload = readPayload(e);
      if (!payload) return;
      e.preventDefault();
      e.stopPropagation();
      const beforeId = isBefore(e) ? tab.id : nextId || null;
      clear();
      applyDrop(payload, session.id, beforeId);
    });
  }
  return row;
}

function tabsBody(session, matches, query, editable, budget) {
  const body = h('div', { class: 'tabs' });
  const matchIds = matches ? new Set(matches.map((m) => m.tab.id)) : null;
  const groups = new Map(session.groups.map((g) => [g.id, g]));
  const limit = state.showAll.has(session.id) ? Infinity : Math.min(MAX_ROWS, budget ? Math.max(0, budget.left) : MAX_ROWS);
  let shown = 0;
  let hidden = 0;
  session.windows.forEach((w, wi) => {
    if (session.windows.length > 1) body.append(h('div', { class: 'window-head' }, `Window ${wi + 1}`));
    let current = null;
    w.tabs.forEach((tab, ti) => {
      if (matchIds && !matchIds.has(tab.id)) return;
      if (shown >= limit) {
        hidden += 1;
        return;
      }
      if (tab.groupId !== current) {
        current = tab.groupId;
        const g = current && groups.get(current);
        if (g) body.append(h('div', { class: 'group-head' }, h('span', { class: 'group-dot', dataset: { color: g.color } }), g.title || 'Untitled group'));
      }
      const next = w.tabs[ti + 1];
      body.append(tabRow(session, tab, next?.id, Boolean(tab.groupId), query, editable));
      shown += 1;
    });
  });
  if (budget && !state.showAll.has(session.id)) budget.left -= shown;
  if (hidden) {
    body.append(h('button', { class: 'more', onclick: () => { state.showAll.add(session.id); body.closest('.card')?.dispatchEvent(new CustomEvent('rerender')); } }, `Show ${plural(hidden, 'more tab')}`));
  }
  return body;
}

function exportMenuItems(sessions, baseName) {
  const save = (name, text, mime) => downloadText(name, text, mime);
  return [
    { label: 'Export as JSON (full backup format)', onclick: () => save(`${baseName}.json`, exportJson(sessions), 'application/json') },
    { label: 'Export as text (one URL per line)', onclick: () => save(`${baseName}.txt`, exportText(sessions)) },
    { label: 'Export as Markdown', onclick: () => save(`${baseName}.md`, exportMarkdown(sessions), 'text/markdown') },
    { label: 'Export as bookmarks file (HTML)', onclick: () => save(`${baseName}.html`, exportBookmarksHtml(sessions), 'text/html') },
  ];
}

const COLOR_NAMES = { grey: 'Grey', blue: 'Blue', red: 'Red', yellow: 'Yellow', green: 'Green', pink: 'Pink', purple: 'Purple', cyan: 'Cyan', orange: 'Orange' };

function tagChip(tag) {
  const active = state.tag.toLowerCase() === tag.toLowerCase();
  return h('button', { class: `chip${active ? ' active' : ''}`, title: active ? 'Show all sessions' : `Show only sessions tagged “${tag}”`, onclick: () => { state.tag = active ? '' : tag; render(); } }, tag);
}

function detailsEditor(session) {
  const tags = h('input', { type: 'text', value: (session.tags ?? []).join(', '), placeholder: 'work, reading, travel', 'aria-label': 'Tags, separated by commas', maxlength: 400 });
  let color = session.color ?? null;
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colour' });
  const drawSwatches = () => {
    swatches.replaceChildren(
      h('button', { class: `swatch none${color == null ? ' on' : ''}`, role: 'radio', 'aria-checked': String(color == null), title: 'No colour', onclick: () => { color = null; drawSwatches(); } }, '∅'),
      ...GROUP_COLORS.map((c) => h('button', { class: `swatch${color === c ? ' on' : ''}`, role: 'radio', 'aria-checked': String(color === c), title: COLOR_NAMES[c], 'aria-label': COLOR_NAMES[c], dataset: { color: c }, onclick: () => { color = c; drawSwatches(); } })),
    );
  };
  drawSwatches();
  const note = h('textarea', { rows: 3, placeholder: 'A note for yourself: what this is for, what to do next…', 'aria-label': 'Note', maxlength: 2000 }, session.note ?? '');
  const close = () => { state.editing = null; render(); };
  const save = () => act(async () => {
    await updateDetails(store, session.id, { tags: tags.value.split(','), color, note: note.value });
    state.editing = null;
  });
  const editor = h(
    'div',
    { class: 'details-editor' },
    h('div', { class: 'editor-title' }, h('strong', {}, 'Tags, colour and note'), earlyBadge()),
    h('label', {}, h('span', {}, `Tags (up to ${MAX_TAGS}, separated by commas)`), tags),
    h('div', {}, h('span', { class: 'label' }, 'Colour'), swatches),
    h('label', {}, h('span', {}, 'Note'), note),
    h('div', { class: 'editor-actions' }, h('button', { onclick: close }, 'Cancel'), h('button', { class: 'primary', onclick: save }, 'Save')),
  );
  editor.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  queueMicrotask(() => tags.focus());
  return editor;
}

function sessionCard(session, matches, { auto = false, budget = null } = {}) {
  const ws = Boolean(session.workspace);
  const isActive = ws && state.activeWorkspace?.id === session.id;
  const query = state.query.trim();
  const open = Boolean(query) || state.expanded.has(session.id);
  const editable = !auto;
  const card = h('section', { class: `card${session.color ? ' colored' : ''}`, dataset: { sessionId: session.id, color: session.color ?? '' } });

  const nameBtn = h('button', { class: 'name', title: editable ? 'Click to rename' : session.name, onclick: () => editable && startRename(session, nameBtn) }, mark(session.name, query));
  const meta = [plural(session.tabCount, 'tab'), `saved ${relativeTime(session.createdAt)}`];
  if (session.windows.length > 1) meta.splice(1, 0, plural(session.windows.length, 'window'));
  if (session.lastOpenedAt) meta.push(`${ws ? 'last used' : 'opened'} ${relativeTime(session.lastOpenedAt)}`);
  if (matches) meta.unshift(`${plural(matches.length, 'match', 'matches')}`);

  const items = [
    { label: 'Restore in this window', onclick: () => restore(session, { target: 'current-window' }) },
    { label: 'Restore without lazy loading', onclick: () => restore(session, { lazy: false }) },
    'sep',
  ];
  if (auto) items.push({ label: 'Keep as a session', onclick: () => act(() => keepAutosave(store, session.id)) });
  else {
    items.push({ label: 'Tags, colour and note…', onclick: () => { state.editing = session.id; render(); } });
    items.push(ws
      ? { label: 'Turn back into a session', onclick: () => act(async () => { await setWorkspaceFlag(store, session.id, false); toast('It is a normal session again, under Sessions.'); }) }
      : { label: 'Make this a workspace', onclick: () => act(async () => { await setWorkspaceFlag(store, session.id, true); toast('Moved to Workspaces. Use “Switch” there to work in it.'); }) });
    items.push({
      label: 'Add tabs from this window',
      onclick: () =>
        act(async () => {
          const win = await chrome.windows.getCurrent();
          const tabs = state.openTabs.filter((t) => t.windowId === win.id);
          let added = 0;
          for (const t of tabs) if (await insertTab(store, session.id, { url: t.url, title: t.title, pinned: t.pinned })) added += 1;
          toast(`Added ${plural(added, 'tab')}.`);
        }),
    });
    items.push({
      label: "Replace with this window's tabs",
      onclick: async () => {
        const win = await chrome.windows.getCurrent();
        const captured = await captureWindows(chrome, { scope: 'window', windowId: win.id });
        const res = await act(() => replaceWithCaptured(store, session.id, captured));
        if (!res) {
          toast('There are no other savable tabs in this window to replace it with.');
          return;
        }
        toast(`Replaced with ${plural(res.session.tabCount, 'tab')} from this window.`, { actionLabel: 'Undo', onAction: () => act(() => revertReplace(store, session.id, res.previous)) });
      },
    });
    items.push({
      label: 'Remove duplicate tabs',
      onclick: () => act(async () => toast((await dedupeSession(store, session.id)) ? 'Duplicates removed.' : 'No duplicates found.')),
    });
  }
  items.push('sep', ...exportMenuItems([session], slug(session.name)), 'sep', {
    label: 'Move to trash',
    danger: true,
    onclick: async () => {
      await act(() => deleteSession(store, session.id));
      toast('Moved to the trash.', { actionLabel: 'Undo', onAction: () => act(() => store.undeleteSession(session.id)) });
    },
  });

  card.append(
    h(
      'div',
      { class: 'card-head' },
      h('button', {
        class: 'toggle',
        'aria-expanded': String(open),
        'aria-label': open ? 'Hide tabs' : 'Show tabs',
        onclick: () => {
          if (state.expanded.has(session.id)) state.expanded.delete(session.id);
          else state.expanded.add(session.id);
          card.dispatchEvent(new CustomEvent('rerender')); // redraw this card only, not the whole list
        },
      }),
      h(
        'div',
        { class: 'card-title' },
        nameBtn,
        h('div', { class: 'meta' }, meta.join(' · ')),
        session.tags?.length ? h('div', { class: 'chips' }, session.tags.map(tagChip)) : null,
        session.note ? h('div', { class: 'note', title: session.note }, mark(session.note, query)) : null,
      ),
      h(
        'div',
        { class: 'card-actions' },
        isActive ? h('span', { class: 'active-badge', title: 'This is the workspace you are in' }, 'Active') : null,
        ws
          ? h('button', { class: 'primary', disabled: isActive ? true : null, 'aria-label': `Switch to ${session.name}`, onclick: () => switchTo(session) }, 'Switch')
          : h('button', { class: 'primary', 'aria-label': `Restore ${session.name}`, onclick: () => restore(session) }, 'Restore'),
        menu('⋯', items, `More actions for ${session.name}`),
      ),
    ),
  );
  if (state.editing === session.id) card.append(detailsEditor(session));
  if (open) card.append(tabsBody(session, matches, query, editable, budget));
  card.addEventListener('rerender', () => card.replaceWith(sessionCard(session, matches, { auto })));

  if (editable) {
    card.addEventListener('dragover', (e) => {
      if (!hasPayload(e) || e.target.closest('.tab')) return;
      e.preventDefault();
      card.classList.add('drop-target');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('drop-target');
    });
    card.addEventListener('drop', (e) => {
      card.classList.remove('drop-target');
      const payload = readPayload(e);
      if (!payload) return;
      e.preventDefault();
      applyDrop(payload, session.id, null);
    });
  }
  return card;
}

// ---- views -------------------------------------------------------------------

// Features that are free for everyone who installs during early access.
function earlyBadge() {
  return h('span', { class: 'early', title: 'Free for everyone who installs Tabmoor during early access, for good.' }, 'Early access');
}

function dayLabel(ts, now = Date.now()) {
  const d = new Date(ts);
  const today = new Date(now);
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

// Timeline cards are grouped under a heading for each day.
function withDayHeadings(results, cardFor) {
  const out = [];
  let last = null;
  for (const r of results) {
    const label = dayLabel(r.session.createdAt);
    if (label !== last) {
      out.push(h('h3', { class: 'day-head' }, label));
      last = label;
    }
    out.push(cardFor(r));
  }
  return out;
}

function listView(sessions, { auto = false, title, emptyTitle, emptyText }) {
  const query = state.query.trim();
  const tags = auto ? [] : allTags(sessions);
  if (state.tag && !tags.some((t) => t.toLowerCase() === state.tag.toLowerCase())) state.tag = '';
  const filtered = auto ? sessions : filterByTag(sessions, state.tag);
  const results = searchSessions(sortSessions(filtered, state.sort), query);
  const tagBar = tags.length ? h('div', { class: 'chips tag-bar', 'aria-label': 'Filter by tag' }, h('span', { class: 'muted' }, 'Tags:'), tags.map(tagChip)) : null;
  const tabTotal = sessions.reduce((n, s) => n + s.tabCount, 0);
  const head = h(
    'div',
    { class: 'view-head' },
    h('h2', {}, title, auto ? earlyBadge() : null),
    h('div', { class: 'muted' }, `${plural(sessions.length, auto ? 'snapshot' : 'session')} · ${plural(tabTotal, 'tab')}`, sessions.length ? [' · ', menu('Export all', exportMenuItems(sessions, auto ? 'tabmoor-autosaves' : 'tabmoor-sessions'), 'Export all sessions')] : null),
  );
  if (!sessions.length) {
    return [head, h('div', { class: 'empty-state' }, h('h3', {}, emptyTitle), h('p', {}, emptyText))];
  }
  if (!results.length) {
    const why = query ? `No saved tab matches “${query}”${state.tag ? ` in sessions tagged “${state.tag}”` : ''}.` : `No session is tagged “${state.tag}”.`;
    return [head, tagBar, h('div', { class: 'empty-state' }, h('h3', {}, 'Nothing matches'), h('p', {}, why))];
  }
  const budget = query ? { left: SEARCH_ROW_BUDGET } : null;
  const cardFor = ({ session, matches }) => sessionCard(session, matches, { auto, budget });
  const intro = auto ? h('p', { class: 'muted timeline-intro' }, 'What you had open, going back 30 days: every recent auto-save, then one per hour for two days, then one per day. Restore any of them, or keep one as a session.') : null;
  const sorted = auto && state.sort === 'newest';
  return [head, intro, tagBar, h('div', { class: 'cards' }, sorted ? withDayHeadings(results, cardFor) : results.map(cardFor))];
}

function workspacesView() {
  const newWs = (scope) => async () => {
    const name = prompt('Name this workspace', scope === 'all' ? 'Everything' : 'Work');
    if (name === null) return;
    await act(async () => {
      const win = await chrome.windows.getCurrent();
      const ws = await createWorkspace(store, chrome, { scope, windowId: win.id, name: name.trim() || 'Workspace' });
      toast(ws ? `Workspace “${ws.name}” saved with ${plural(ws.tabCount, 'tab')}. It is now your active workspace.` : 'There were no savable tabs to put in a workspace.');
    });
  };
  const head = h(
    'div',
    { class: 'view-head' },
    h('h2', {}, 'Workspaces', earlyBadge()),
    h('div', {}, h('button', { class: 'primary', onclick: newWs('window') }, 'New from this window'), h('button', { onclick: newWs('all') }, 'New from all windows')),
  );
  const intro = h('p', { class: 'muted timeline-intro' }, 'A workspace is a set of windows you switch between, such as Work and Personal. Switching saves the windows of the workspace you are in, opens the other one, and then closes the old tabs. Pinned tabs stay open in every workspace.');
  if (!state.workspaces.length) {
    return [head, intro, h('div', { class: 'empty-state' }, h('h3', {}, 'No workspaces yet'), h('p', {}, 'Open the tabs for one area of your life, then choose “New from this window”. You can also turn any session into a workspace from its ⋯ menu.'))];
  }
  const list = sortSessions(state.workspaces, 'recentlyOpened');
  return [head, intro, h('div', { class: 'cards' }, list.map((s) => sessionCard(s, null)))];
}

function trashView() {
  const sorted = [...state.trash].sort((a, b) => b.deletedAt - a.deletedAt);
  const days = state.settings.trashDays;
  const head = h(
    'div',
    { class: 'view-head' },
    h('h2', {}, 'Trash'),
    h('div', {}, sorted.length ? confirmButton('Empty trash', 'Click again to delete forever', () => act(async () => { await snapshotBeforeChange(store); await store.emptyTrash(); toast('Trash emptied.'); }), 'danger') : null),
  );
  if (!sorted.length) return [head, h('div', { class: 'empty-state' }, h('h3', {}, 'The trash is empty'), h('p', {}, `Deleted sessions wait here for ${plural(days, 'day')} before they are removed for good.`))];
  const box = h('div', { class: 'card' });
  for (const s of sorted) {
    const left = Math.max(0, Math.ceil(days - (Date.now() - s.deletedAt) / 86400000));
    box.append(
      h(
        'div',
        { class: 'row-item' },
        h('div', { class: 'grow' }, h('div', {}, s.name), h('div', { class: 'sub' }, `${plural(s.tabCount, 'tab')} · deleted ${relativeTime(s.deletedAt)} · removed for good in ${plural(left, 'day')}`)),
        h('button', { onclick: () => act(async () => { await store.undeleteSession(s.id); toast('Session restored from the trash.'); }) }, 'Put back'),
        confirmButton('Delete', 'Delete forever?', () => act(() => store.purgeSession(s.id)), 'danger'),
      ),
    );
  }
  return [head, box];
}

function backupsView() {
  const { lastBackup, backupError } = state.meta;
  const parts = [h('div', { class: 'view-head' }, h('h2', {}, 'Backups'), h('button', { class: 'primary', onclick: () => act(async () => {
    const r = await createSnapshot(store, { reason: 'manual', force: true });
    await pruneSnapshots(store);
    toast(r.created ? 'Backup created and verified.' : 'Nothing to back up yet.');
  }) }, 'Back up now'))];

  if (backupError) {
    parts.push(h('div', { class: 'panel bad' }, h('h3', {}, 'The last backup failed'), h('div', {}, backupError.message), h('div', { class: 'muted' }, `At ${formatDateTime(backupError.at)}. Try “Back up now”, and export a JSON copy of your sessions as a precaution.`)));
  } else {
    parts.push(h('div', { class: 'panel' }, h('h3', {}, lastBackup ? `Last backup ${relativeTime(lastBackup.at)}` : 'No backup yet'), h('div', { class: 'muted' }, `Backups are compressed, checksummed and read back to prove they work. They are kept on this device, made every ${plural(state.settings.snapshotHours, 'hour')} when something changed, and before risky changes.`)));
  }
  if (state.meta.lastError) {
    const e = state.meta.lastError;
    parts.push(h('div', { class: 'panel' }, h('h3', {}, 'Last background error'), h('div', { class: 'muted' }, `${e.where}: ${e.message} (${formatDateTime(e.at)})`)));
  }

  if (!state.snapshots.length) {
    parts.push(h('div', { class: 'empty-state' }, h('h3', {}, 'No snapshots yet'), h('p', {}, 'The first one is made automatically once you have saved sessions.')));
    return parts;
  }
  const box = h('div', { class: 'card' });
  for (const s of state.snapshots) {
    box.append(
      h(
        'div',
        { class: 'row-item' },
        h('div', { class: 'grow' }, h('div', {}, formatDateTime(s.createdAt)), h('div', { class: 'sub' }, `${REASONS[s.reason] ?? s.reason} · ${plural(s.sessionCount, 'session')} · ${plural(s.tabCount, 'tab')} · ${formatBytes(s.bytes)}`)),
        h('button', { onclick: async () => { const r = await verifySnapshot(store, s.id); toast(r.ok ? 'This backup is intact.' : `This backup is damaged: ${r.error}`, { timeout: 9000 }); } }, 'Verify'),
        h('button', { onclick: async () => {
          try {
            const payload = await readSnapshotPayload(store, s.id);
            downloadText(`tabmoor-backup-${new Date(s.createdAt).toISOString().slice(0, 10)}.json`, exportJson(payload.sessions), 'application/json');
          } catch (err) { toast(`Could not read this backup: ${err.message}`, { timeout: 9000 }); }
        } }, 'Download'),
        confirmButton('Restore', 'Restore? Nothing is removed', () => act(async () => {
          const r = await restoreSnapshot(store, s.id);
          toast(`Restored ${plural(r.restored, 'session')} from this backup. A backup of the previous state was made first.`, { timeout: 9000 });
        })),
        confirmButton('Delete', 'Delete?', () => act(() => store.deleteSnapshot(s.id)), 'danger'),
      ),
    );
  }
  parts.push(box);
  return parts;
}

const SETTINGS_SCHEMA = [
  { key: 'autosaveEnabled', type: 'bool', label: 'Auto-save open tabs', desc: 'Keeps a rolling copy of everything that is open, so a crash never costs much.' },
  { key: 'autosaveMinutes', type: 'number', label: 'Auto-save every (minutes)', min: 1, max: 240 },
  { key: 'autosaveKeep', type: 'number', label: 'Recent auto-saves to keep in full', min: 1, max: 100, desc: 'Older ones are thinned out: one per hour for two days, then one per day for 30 days.' },
  { key: 'snapshotHours', type: 'number', label: 'Back up every (hours)', min: 1, max: 168, desc: 'Backups are only made when something changed.' },
  { key: 'trashDays', type: 'number', label: 'Keep deleted sessions for (days)', min: 1, max: 365 },
  { key: 'lazyRestore', type: 'bool', label: 'Restore tabs lazily', desc: 'Tabs open as light placeholders and load when you first view them. Prevents memory spikes with big sessions.' },
  { key: 'closeAfterSave', type: 'bool', label: 'Close tabs after saving with the shortcut', desc: 'Pinned tabs always stay open.' },
  { key: 'theme', type: 'select', label: 'Theme', options: [['system', 'Match the system'], ['light', 'Light'], ['dark', 'Dark']] },
];

async function syncNow({ quiet = false } = {}) {
  const response = await chrome.runtime.sendMessage({ type: 'sync-now' }).catch((err) => ({ ok: false, error: err.message }));
  await refresh();
  if (quiet) return;
  if (!response?.ok) toast(`Sync failed: ${response?.error ?? 'no response'}`, { timeout: 9000 });
  else if (response.status?.needsPermission) toast('Sync is paused: click “Resume sync” to let Tabmoor use the folder again.', { timeout: 9000 });
  else if (response.status?.problems?.length) toast(`Synced, but ${plural(response.status.problems.length, 'file')} could not be read. See Settings.`, { timeout: 9000 });
  else toast('Synced.');
}

function syncPanel() {
  const { syncFolder, syncStatus, deviceName, hasPassphrase } = state.meta;
  const panel = h('div', { class: 'panel' }, h('h3', {}, 'Sync between your computers', earlyBadge()));
  panel.append(h('p', { class: 'muted' }, 'Choose a folder that your cloud drive keeps in sync (OneDrive, Dropbox, Google Drive or any shared folder), and choose the same folder in Tabmoor on your other computers. Each computer writes its own file there. There is no Tabmoor server and no account. Auto-saves stay on each computer.'));

  const choose = h('button', { class: syncFolder ? '' : 'primary', onclick: async () => {
    if (typeof window.showDirectoryPicker !== 'function') { toast('This browser cannot pick folders.'); return; }
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'tabmoor-sync', mode: 'readwrite' });
    } catch {
      return; // cancelled
    }
    await store.setMeta('syncFolder', dir);
    await store.setMeta('syncStatus', null);
    await syncNow();
  } }, syncFolder ? 'Change folder…' : 'Choose a folder…');

  if (!syncFolder) {
    panel.append(h('div', { class: 'setting' }, h('div', {}, h('div', {}, 'Not set up'), h('div', { class: 'desc' }, 'Your sessions and workspaces stay on this computer until you choose a folder.')), choose));
    return panel;
  }
  let line;
  if (syncStatus?.needsPermission) line = h('div', { class: 'desc bad-text' }, 'Paused: the browser needs your permission again to use the folder (this can happen after a restart).');
  else if (syncStatus?.at) {
    const others = syncStatus.devices?.length ? ` with ${syncStatus.devices.map((d) => d.name).join(', ')}` : ' (no other computers yet)';
    line = h('div', { class: 'desc' }, `Last synced ${relativeTime(syncStatus.at)}${others}.`);
  } else line = h('div', { class: 'desc' }, 'Not synced yet.');
  const resume = h('button', { class: 'primary', onclick: async () => {
    const granted = await syncFolder.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (granted === 'granted') await syncNow();
    else toast('Permission was not given, so sync stays paused.');
  } }, 'Resume sync');
  panel.append(h('div', { class: 'setting' }, h('div', {}, h('div', {}, `Folder: ${syncFolder.name}`), line), h('div', { class: 'row-buttons' }, syncStatus?.needsPermission ? resume : h('button', { onclick: () => syncNow() }, 'Sync now'), choose)));

  if (syncStatus?.problems?.length) {
    panel.append(h('div', { class: 'panel bad' }, h('h3', {}, 'Some files could not be read'), ...syncStatus.problems.map((p) => h('div', { class: 'muted' }, `${p.file || 'Sync'}: ${p.problem}`)), h('div', { class: 'muted' }, 'Nothing was lost: unreadable files are skipped until they can be read.')));
  }

  const name = h('input', { type: 'text', value: deviceName, placeholder: 'For example: Home laptop', maxlength: 40, 'aria-label': 'Name of this computer' });
  name.addEventListener('change', () => act(async () => { await store.setMeta('deviceName', name.value.trim()); toast('Saved. Other computers see the new name after the next sync.'); }));
  panel.append(h('div', { class: 'setting' }, h('label', {}, h('div', {}, 'Name of this computer'), h('div', { class: 'desc' }, 'Shown on your other computers.')), name));

  const pass = h('input', { type: 'password', placeholder: hasPassphrase ? 'Set (hidden)' : 'Optional', autocomplete: 'new-password', 'aria-label': 'Sync passphrase' });
  const savePass = h('button', { onclick: () => act(async () => {
    const value = pass.value;
    await store.setMeta('syncPassphrase', value);
    pass.value = '';
    toast(value ? 'Passphrase saved. Use the same one on every computer.' : 'Encryption is off: the sync files are no longer protected with a passphrase.');
    await syncNow({ quiet: true });
  }) }, 'Save passphrase');
  panel.append(h('div', { class: 'setting' }, h('label', {}, h('div', {}, 'Passphrase (optional)'), h('div', { class: 'desc' }, 'Encrypts the files in the cloud folder, so the cloud service cannot read your tabs. Use the same passphrase on every computer. It is stored only on this computer; if you forget it, set a new one on all of them. Leave it empty and save to switch encryption off.')), h('div', { class: 'row-buttons' }, pass, savePass)));

  panel.append(h('div', { class: 'setting' }, h('div', {}, h('div', {}, 'Stop syncing'), h('div', { class: 'desc' }, 'Your sessions stay on this computer, and the files in the folder are left alone.')), confirmButton('Stop syncing', 'Click again to stop', () => act(async () => { await store.setMeta('syncFolder', null); await store.setMeta('syncStatus', null); toast('Sync stopped on this computer.'); }), 'danger')));
  return panel;
}

function settingsView() {
  const panel = h('div', { class: 'panel' });
  for (const def of SETTINGS_SCHEMA) {
    const id = `set-${def.key}`;
    const value = state.settings[def.key];
    let input;
    if (def.type === 'bool') input = h('input', { id, type: 'checkbox', checked: value ? true : null });
    else if (def.type === 'number') input = h('input', { id, type: 'number', min: def.min, max: def.max, value });
    else input = h('select', { id }, def.options.map(([v, l]) => h('option', { value: v, selected: v === value ? true : null }, l)));
    input.addEventListener('change', () =>
      act(async () => {
        let next;
        if (def.type === 'bool') next = input.checked;
        else if (def.type === 'number') next = Math.min(def.max, Math.max(def.min, Math.round(Number(input.value) || def.min)));
        else next = input.value;
        state.settings = await store.setSettings({ [def.key]: next });
        applyTheme(state.settings.theme);
        chrome.runtime.sendMessage({ type: 'settings-changed' }).catch(() => {});
      }, { quiet: false }),
    );
    panel.append(h('div', { class: 'setting' }, h('label', { for: id }, h('div', {}, def.label), def.desc ? h('div', { class: 'desc' }, def.desc) : null), input));
  }
  const extras = h('div', { class: 'panel' }, h('h3', {}, 'More'));
  if (LINKS.coffee) {
    extras.append(h('div', { class: 'setting' }, h('div', {}, h('div', {}, 'Support Tabmoor'), h('div', { class: 'desc' }, 'Tabmoor is made by one person. If it saves you time, you can buy me a coffee.')), h('a', { class: 'button-link', href: LINKS.coffee, target: '_blank', rel: 'noopener' }, '☕ Buy me a coffee')));
  }
  const usage = h('div', { class: 'muted' }, 'Calculating storage use…');
  navigator.storage?.estimate?.().then((e) => { usage.textContent = `Storage used on this device: ${formatBytes(e.usage ?? 0)}.`; }).catch(() => { usage.textContent = ''; });
  extras.append(
    usage,
    h('div', { class: 'setting' }, h('div', {}, h('div', {}, 'Keyboard shortcuts'), h('div', { class: 'desc' }, 'Save window: Alt+Shift+S. Open manager: Alt+Shift+M. You can change them in the browser.')), h('button', { onclick: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Change shortcuts')),
    h('div', { class: 'setting' }, h('div', {}, h('div', {}, 'Privacy'), h('div', { class: 'desc' }, 'Sessions and backups never leave this device. There is no account and no tracking. Incognito windows are never read.'))),
  );
  return [h('div', { class: 'view-head' }, h('h2', {}, 'Settings')), syncPanel(), panel, extras];
}

// ---- open tabs panel -----------------------------------------------------------

function renderOpenPanel() {
  const el = $('open-panel');
  el.hidden = !state.panel;
  $('toggle-open').setAttribute('aria-pressed', String(state.panel));
  document.querySelector('.app').classList.toggle('with-panel', state.panel);
  if (!state.panel) return;
  el.replaceChildren(h('h2', {}, 'Open tabs'), h('p', { class: 'hint' }, 'Drag a tab onto a session to add it. “Saved” marks tabs you already have in a session.'));
  if (!state.openTabs.length) el.append(h('div', { class: 'muted' }, 'No other tabs are open in this window.'));
  for (const t of state.openTabs) {
    const row = h('div', { class: 'tab', draggable: 'true', title: t.url }, favicon(t.url), h('span', { class: 'title', style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, t.title || t.url), state.saved.has(t.url) ? h('span', { class: 'badge' }, 'Saved') : null);
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'open-tab', url: t.url, title: t.title }));
      e.dataTransfer.setData('text/plain', t.url);
      e.dataTransfer.effectAllowed = 'copy';
    });
    el.append(row);
  }
}

// ---- main render -------------------------------------------------------------------

function render() {
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.toggleAttribute('aria-current', btn.dataset.view === state.view);
    if (btn.dataset.view === state.view) btn.setAttribute('aria-current', 'page');
  }
  $('count-sessions').textContent = state.sessions.length || '';
  $('count-autosaves').textContent = state.autosaves.length || '';
  $('count-workspaces').textContent = state.workspaces.length || '';
  $('count-trash').textContent = state.trash.length || '';
  $('count-backups').textContent = state.snapshots.length || '';
  const listing = state.view === 'sessions' || state.view === 'autosaves';
  $('search').closest('header').querySelectorAll('#search, #sort').forEach((el) => { el.hidden = !listing; });
  $('nav-foot').textContent = state.meta.backupError
    ? 'The last backup failed. Open Backups.'
    : state.meta.syncStatus?.needsPermission
      ? 'Sync is paused. Open Settings to resume.'
      : state.meta.syncFolder
        ? `Synced through your folder${state.meta.syncStatus?.at ? `, ${relativeTime(state.meta.syncStatus.at)}` : ''}.`
        : 'Everything stays on this device.';

  let content;
  if (state.view === 'sessions') {
    content = listView(state.sessions, {
      title: 'Sessions',
      emptyTitle: 'No saved sessions yet',
      emptyText: 'Use “Save this window” to keep your open tabs. You can also import from OneTab, a bookmarks file or a list of links.',
    });
  } else if (state.view === 'workspaces') {
    content = workspacesView();
  } else if (state.view === 'autosaves') {
    content = listView(state.autosaves, {
      auto: true,
      title: 'Timeline',
      emptyTitle: 'Nothing in the timeline yet',
      emptyText: state.settings.autosaveEnabled ? 'A copy of your open tabs is saved here every few minutes when something changed.' : 'Auto-save is turned off in Settings.',
    });
  } else if (state.view === 'trash') content = trashView();
  else if (state.view === 'backups') content = backupsView();
  else content = settingsView();
  viewEl.replaceChildren(...content.filter(Boolean));
  renderOpenPanel();
}

function setView(view) {
  state.view = VIEWS.includes(view) ? view : 'sessions';
  if (location.hash.slice(1) !== state.view) history.replaceState(null, '', `#${state.view}`);
  render();
}

// ---- import --------------------------------------------------------------------------

async function importFiles(files) {
  let sessionCount = 0;
  let tabCount = 0;
  const problems = [];
  await act(async () => {
    for (const file of files) {
      const parsed = parseImport(await file.text());
      problems.push(...parsed.warnings.map((w) => `${file.name}: ${w}`));
      if (!parsed.sessions.length) continue;
      await snapshotBeforeChange(store);
      await store.putSessions(parsed.sessions);
      sessionCount += parsed.sessions.length;
      tabCount += parsed.sessions.reduce((n, s) => n + s.tabCount, 0);
    }
  });
  if (sessionCount) toast(`Imported ${plural(sessionCount, 'session')} with ${plural(tabCount, 'tab')}.${problems.length ? ` ${problems.length} notice(s): ${problems[0]}` : ''}`, { timeout: 10000 });
  else toast(problems[0] ?? 'Nothing could be imported from that file.', { timeout: 10000 });
}

// ---- start ---------------------------------------------------------------------------

function loadPrefs() {
  try {
    const prefs = JSON.parse(localStorage.getItem('tabmoor.prefs') ?? '{}');
    if (typeof prefs.sort === 'string') state.sort = prefs.sort;
    if (typeof prefs.panel === 'boolean') state.panel = prefs.panel;
  } catch {
    /* storage unavailable: defaults are fine */
  }
}

function savePrefs() {
  try {
    localStorage.setItem('tabmoor.prefs', JSON.stringify({ sort: state.sort, panel: state.panel }));
  } catch {
    /* ignore */
  }
}

async function init() {
  store = await getStore();
  loadPrefs();
  $('sort').value = state.sort;
  for (const btn of document.querySelectorAll('.nav-item')) btn.addEventListener('click', () => { setView(btn.dataset.view); refresh().catch(() => {}); });
  window.addEventListener('hashchange', () => setView(location.hash.slice(1)));
  let searchTimer;
  $('search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; render(); }, 150);
  });
  $('search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { clearTimeout(searchTimer); e.target.value = ''; state.query = ''; render(); } });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; savePrefs(); render(); });
  $('save-window').addEventListener('click', () => act(async () => {
    const win = await chrome.windows.getCurrent();
    const saved = await saveOpenTabs(store, chrome, { scope: 'window', windowId: win.id });
    toast(saved ? `Saved ${plural(saved.tabCount, 'tab')} as “${saved.name}”.` : 'There were no other savable tabs in this window.');
    if (saved) setView('sessions');
  }));
  $('save-all').addEventListener('click', () => act(async () => {
    const saved = await saveOpenTabs(store, chrome, { scope: 'all' });
    toast(saved ? `Saved ${plural(saved.tabCount, 'tab')} from all windows.` : 'There were no savable tabs.');
    if (saved) setView('sessions');
  }));
  $('import').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', async (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await importFiles(files); });
  $('toggle-open').addEventListener('click', async () => { state.panel = !state.panel; savePrefs(); await loadOpenTabs(); render(); });
  // One delegated listener closes any open menu when the click lands outside it.
  document.addEventListener('click', (e) => {
    for (const d of document.querySelectorAll('details.menu[open]')) if (!d.contains(e.target)) d.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      $('search').focus();
    }
  });
  onChanged(() => refresh());
  let timer;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => loadOpenTabs().then(renderOpenPanel), 400); };
  for (const ev of ['onCreated', 'onRemoved', 'onUpdated']) chrome.tabs[ev]?.addListener(soon);

  await load();
  await loadOpenTabs();
  setView(location.hash.slice(1) || 'sessions');
  // Opening the manager is a good moment to sync, when a folder is set up and still allowed.
  if (state.meta.syncFolder && (await state.meta.syncFolder.queryPermission?.({ mode: 'readwrite' })) === 'granted') syncNow({ quiet: true });
}

init().catch((err) => {
  console.error(err);
  viewEl.replaceChildren(h('div', { class: 'empty-state' }, h('h3', {}, 'The manager could not start'), h('p', {}, err.message)));
});
