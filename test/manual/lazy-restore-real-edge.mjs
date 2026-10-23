// Manual check (Windows + installed Microsoft Edge): proves lazy restore in a real, visible
// browser. Playwright forces every page to look "visible", so this talks to Edge over raw CDP
// instead. Expected: all but the active tab stay as placeholders with their saved titles, and
// activating one loads its real page while the rest stay unloaded.
//   Run: node test/manual/lazy-restore-real-edge.mjs   (a browser window opens briefly)
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, build, distDir } from '../e2e/helpers.js';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9333;
build();
const server = await startServer();
const dir = mkdtempSync(join(tmpdir(), 'tabanchor-real-'));
const edge = spawn(
  EDGE,
  [
    `--user-data-dir=${dir}`,
    `--remote-debugging-port=${PORT}`,
    '--remote-allow-origins=*',
    `--load-extension=${distDir}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(path, init) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, init);
  return res.json();
}

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* retry */
    }
    if (Date.now() > end) throw new Error('timeout');
    await sleep(300);
  }
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const ready = new Promise((r) => (ws.onopen = r));
  return {
    ready,
    async eval(expression) {
      await ready;
      const my = ++id;
      const p = new Promise((r) => pending.set(my, r));
      ws.send(JSON.stringify({ id: my, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      const msg = await p;
      if (msg.result?.exceptionDetails) throw new Error(JSON.stringify(msg.result.exceptionDetails).slice(0, 400));
      return msg.result?.result?.value;
    },
    close: () => ws.close(),
  };
}

try {
  const sw = await waitFor(async () => (await json('/json')).find((t) => t.type === 'service_worker' && t.url.includes('service-worker.js')));
  const extId = new URL(sw.url).host;
  console.log('extension id', extId);
  const page = await json(`/json/new?${encodeURIComponent(`chrome-extension://${extId}/pages/manager.html`)}`, { method: 'PUT' });
  const c = cdp(page.webSocketDebuggerUrl);
  await sleep(1500);

  const N = 12;
  const res = await c.eval(`(async () => {
    const { openStore } = await import('chrome-extension://${extId}/lib/storage.js');
    const { makeSession, makeTab } = await import('chrome-extension://${extId}/lib/model.js');
    const store = await openStore();
    const tabs = Array.from({ length: ${N} }, (_, i) => makeTab({ url: '${server.base}/real-' + i, title: 'Real ' + i, active: i === 0 }));
    const s = makeSession({ name: 'Real test', windows: [{ tabs }] });
    await store.putSession(s);
    const r = await chrome.runtime.sendMessage({ type: 'restore-session', sessionId: s.id });
    return JSON.stringify(r);
  })()`);
  console.log('restore response', res);
  await sleep(3000);

  const snapshot = () =>
    c.eval(`(async () => {
      const tabs = (await chrome.tabs.query({})).filter((t) => /real-|lazy\\.html/.test(t.url || t.pendingUrl || ''));
      return JSON.stringify(tabs.map((t) => ({ id: t.id, lazy: (t.url || '').includes('lazy.html'), active: t.active, title: t.title, url: t.url })));
    })()`);
  const before = JSON.parse(await snapshot());
  console.log(`tabs: ${before.length}, lazy placeholders: ${before.filter((t) => t.lazy).length}, active: ${before.filter((t) => t.active).length}`);
  console.log('lazy titles:', before.filter((t) => t.lazy).slice(0, 3).map((t) => t.title));
  const target = before.find((t) => t.lazy);
  if (target) {
    await c.eval(`(async () => {
      const t = await chrome.tabs.update(${target.id}, { active: true });
      await chrome.windows.update(t.windowId, { state: 'normal', focused: true, drawAttention: true });
      return 'ok';
    })()`);
    await sleep(3500);
    console.log('window states:', await c.eval(`chrome.windows.getAll().then((w) => JSON.stringify(w.map((x) => [x.id, x.state, x.focused])))`));
    const after = JSON.parse(await snapshot());
    const t2 = after.find((t) => t.id === target.id);
    console.log('activated one placeholder -> lazy:', t2.lazy, '| title:', t2.title, '| url:', t2.url);
    console.log('placeholders remaining:', after.filter((t) => t.lazy).length);
  }
  c.close();

  // What happens to restored-but-unviewed placeholder tabs if the extension reloads (an update)?
  const beforeReload = JSON.parse(await (async () => {
    const sw2 = (await json('/json')).find((t) => t.type === 'service_worker' && t.url.includes('service-worker.js'));
    const w = cdp(sw2.webSocketDebuggerUrl);
    const out = await w.eval(`chrome.tabs.query({}).then((tabs) => JSON.stringify(tabs.filter((t) => /real-|lazy\.html/.test(t.url || t.pendingUrl || '')).length))`);
    await w.eval('setTimeout(() => chrome.runtime.reload(), 100); 1');
    w.close();
    return out;
  })());
  await sleep(7000);
  const sw3 = await waitFor(async () => (await json('/json')).find((t) => t.type === 'service_worker' && t.url.includes('service-worker.js')));
  const w3 = cdp(sw3.webSocketDebuggerUrl);
  const afterReload = JSON.parse(await w3.eval(`chrome.tabs.query({}).then((tabs) => JSON.stringify(tabs.filter((t) => /real-|lazy\.html/.test(t.url || t.pendingUrl || '')).map((t) => ({ url: t.url, title: t.title }))))`));
  console.log(`extension reload: restored tabs before = ${beforeReload}, after recovery = ${afterReload.length} (expected: the same number, reopened as placeholders)`);
  console.log('sample after reload:', afterReload.slice(0, 3));
  w3.close();
} finally {
  edge.kill();
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*tabanchor-real-*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"]);
  } catch {}
  await sleep(800);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
  await server.close();
  process.exit(0);
}
