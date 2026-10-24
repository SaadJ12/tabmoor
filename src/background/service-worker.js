// Background service worker. It holds no state in memory (Chrome stops it when idle): all work
// is driven by alarms, shortcuts and messages, and everything is stored in IndexedDB.
import { openStore } from '../lib/storage.js';
import { saveOpenTabs } from '../lib/capture.js';
import { runAutosave, runScheduledBackup } from '../lib/autosave.js';
import { restoreSession } from '../lib/restore.js';
import { addPending, dropPendingTab, clearPending, recoverPending } from '../lib/pending.js';
import { notifyChanged } from '../lib/channel.js';
import { switchWorkspace } from '../lib/workspaces.js';
import { syncWithFolder } from '../lib/sync.js';

const ALARMS = { autosave: 'autosave', backup: 'backup', purge: 'purge', sync: 'sync' };

let storePromise;
function getStore() {
  storePromise ??= openStore();
  return storePromise;
}

async function scheduleAlarms() {
  const store = await getStore();
  const settings = await store.getSettings();
  await chrome.alarms.clear(ALARMS.autosave);
  if (settings.autosaveEnabled) {
    chrome.alarms.create(ALARMS.autosave, { delayInMinutes: 1, periodInMinutes: Math.max(1, settings.autosaveMinutes) });
  }
  // The backup alarm only checks whether a backup is due; the interval is a setting.
  chrome.alarms.create(ALARMS.backup, { delayInMinutes: 2, periodInMinutes: 30 });
  chrome.alarms.create(ALARMS.purge, { delayInMinutes: 5, periodInMinutes: 24 * 60 });
  chrome.alarms.create(ALARMS.sync, { delayInMinutes: 1, periodInMinutes: 5 });
}

async function recordError(where, err) {
  console.error(`[Tabmoor] ${where} failed`, err);
  try {
    const store = await getStore();
    await store.setMeta('lastError', { where, message: String(err?.message ?? err), at: Date.now() });
  } catch {
    /* nothing more we can do */
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  scheduleAlarms().catch((err) => recordError('install', err));
  // Early access: everyone who installs before the early-access end date keeps the new features
  // free for good. Record when this browser first installed Tabmoor (kept on this device only).
  getStore()
    .then(async (store) => {
      if ((await store.getMeta('installedAt')) == null) await store.setMeta('installedAt', Date.now());
    })
    .catch((err) => recordError('install-date', err));
  // An extension update closes unloaded placeholder tabs (they are extension pages). Reopen them.
  if (details.reason === 'update') {
    getStore()
      .then((store) => recoverPending(chrome, store))
      .then((r) => r.recovered && notifyChanged())
      .catch((err) => recordError('recover', err));
  }
});

chrome.runtime.onStartup.addListener(() => {
  scheduleAlarms().catch((err) => recordError('startup', err));
  // The browser restores its own tabs on startup, with new ids, so forget the old list.
  getStore()
    .then((store) => clearPending(store))
    .catch((err) => recordError('startup-clear', err));
});

// A placeholder stops being pending once it loads its real page or is closed.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url || changeInfo.url.includes('/pages/lazy.html')) return;
  getStore()
    .then((store) => dropPendingTab(store, tabId))
    .catch((err) => recordError('pending-update', err));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  getStore()
    .then((store) => dropPendingTab(store, tabId))
    .catch((err) => recordError('pending-remove', err));
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    const store = await getStore();
    const settings = await store.getSettings();
    if (alarm.name === ALARMS.autosave && settings.autosaveEnabled) {
      const r = await runAutosave(store, chrome, { keep: settings.autosaveKeep });
      if (r.saved) notifyChanged();
    } else if (alarm.name === ALARMS.backup) {
      await runScheduledBackup(store, { intervalHours: settings.snapshotHours });
    } else if (alarm.name === ALARMS.sync) {
      await runSync();
    } else if (alarm.name === ALARMS.purge) {
      await store.purgeTrashOlderThan(settings.trashDays * 24 * 3600 * 1000);
    }
  } catch (err) {
    await recordError(alarm.name, err);
  }
});

// Folder sync. The folder is chosen in the manager page (the service worker cannot show a picker).
// If Windows or the browser no longer lets Tabmoor use the folder (for example after a restart),
// sync pauses until the user clicks "Resume" in the manager.
let syncing = null;
async function runSync() {
  syncing ??= (async () => {
    const store = await getStore();
    const folder = await store.getMeta('syncFolder');
    if (!folder) return { ok: false, notSetUp: true };
    const permission = await folder.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted') {
      const status = { ...((await store.getMeta('syncStatus')) ?? {}), needsPermission: true };
      await store.setMeta('syncStatus', status);
      return status;
    }
    const status = await syncWithFolder(store, folder, {
      passphrase: (await store.getMeta('syncPassphrase')) ?? '',
      deviceName: (await store.getMeta('deviceName')) ?? '',
    });
    if (status.added || status.updated || status.trashed) notifyChanged();
    return status;
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function flashBadge(text, color) {
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2000);
}

async function openManager() {
  const url = chrome.runtime.getURL('pages/manager.html');
  const existing = await chrome.tabs.query({ url });
  if (existing.length) {
    await chrome.tabs.update(existing[0].id, { active: true });
    await chrome.windows.update(existing[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  try {
    if (command === 'save-window') {
      const store = await getStore();
      const settings = await store.getSettings();
      const saved = await saveOpenTabs(store, chrome, { scope: 'window', closeAfter: settings.closeAfterSave });
      notifyChanged();
      await flashBadge(saved ? String(saved.tabCount) : '0', saved ? '#16a34a' : '#64748b');
    } else if (command === 'open-manager') {
      await openManager();
    }
  } catch (err) {
    await recordError(command, err);
    await flashBadge('!', '#dc2626');
  }
});

// Restoring runs here, not in the popup: opening a new window closes the popup, which would
// stop a restore half way. The service worker stays alive while its extension calls are pending.
async function handleRestore(message) {
  const store = await getStore();
  const session = await store.getSession(message.sessionId);
  if (!session) throw new Error('That session no longer exists');
  const settings = await store.getSettings();
  const options = {
    lazy: message.lazy ?? settings.lazyRestore,
    target: message.target === 'current-window' ? 'current-window' : 'new-window',
    selection: Array.isArray(message.tabIds) ? new Set(message.tabIds) : null,
  };
  if (options.target === 'current-window') {
    options.windowId = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
  }
  const result = await restoreSession(chrome, session, options);
  await addPending(store, result.placeholders);
  await store.markOpened(session.id);
  notifyChanged();
  return result;
}

// Saving also runs here: "save and close" activates a manager tab, which closes the popup and
// would stop the popup's own code before it had closed the saved tabs.
async function handleSave(message) {
  const store = await getStore();
  const saved = await saveOpenTabs(store, chrome, {
    scope: message.scope === 'all' ? 'all' : 'window',
    windowId: Number.isInteger(message.windowId) ? message.windowId : undefined,
    closeAfter: message.closeAfter === true,
  });
  notifyChanged();
  return saved ? { id: saved.id, name: saved.name, tabCount: saved.tabCount } : null;
}

async function handleSwitch(message) {
  const store = await getStore();
  const settings = await store.getSettings();
  const result = await switchWorkspace(store, chrome, message.workspaceId, { lazy: settings.lazyRestore });
  await addPending(store, result.opened.placeholders);
  notifyChanged();
  return { saved: result.saved, closed: result.closed, tabs: result.opened.tabs, failures: result.opened.failures.length, previousId: result.previousId, leftOpen: result.leftOpen };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'sync-now') {
    runSync().then(
      (status) => sendResponse({ ok: true, status }),
      async (err) => {
        await recordError('sync', err);
        const store = await getStore();
        const status = { at: Date.now(), ok: false, problems: [{ file: '', problem: String(err?.message ?? err) }] };
        await store.setMeta('syncStatus', status);
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      },
    );
    return true;
  }
  if (message?.type === 'switch-workspace') {
    handleSwitch(message).then(
      (result) => sendResponse({ ok: true, result }),
      (err) => {
        recordError('workspace', err);
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      },
    );
    return true;
  }
  if (message?.type === 'settings-changed') {
    scheduleAlarms().catch((err) => recordError('settings', err));
  } else if (message?.type === 'save-tabs') {
    handleSave(message).then(
      (saved) => sendResponse({ ok: true, saved }),
      (err) => {
        recordError('save', err);
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      },
    );
    return true;
  } else if (message?.type === 'restore-session') {
    handleRestore(message).then(
      (result) => sendResponse({ ok: true, result }),
      (err) => {
        recordError('restore', err);
        sendResponse({ ok: false, error: String(err?.message ?? err) });
      },
    );
    return true; // keep the message channel open for the async response
  }
  return false;
});
