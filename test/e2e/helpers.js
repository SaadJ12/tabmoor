// End-to-end helpers: launch Playwright's Chromium with the built extension loaded and serve a few
// local test pages. Run `npm run build` first (the test script does this itself).
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const distDir = join(root, 'dist');

export function build() {
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
}

// Serves /<name> as a tiny page whose title is "Page <name>".
export async function startServer() {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1).split('?')[0]) || 'index';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Page ${name}</title><h1>${name}</h1>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

export async function launch() {
  const userDataDir = mkdtempSync(join(tmpdir(), 'tabanchor-e2e-'));
  // E2E_CHANNEL: 'chromium' (Playwright's own build), 'msedge' or 'chrome'. Windows defaults to
  // the installed Edge because Playwright's Chromium needs a newer Visual C++ runtime than some
  // machines have. Recent branded browsers ignore --load-extension unless the feature below is
  // switched off, so it is always passed.
  const channel = process.env.E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chromium');
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel,
    headless: process.env.E2E_HEADED ? false : true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
    ],
  });
  let [worker] = context.serviceWorkers();
  worker ??= await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(worker.url()).host;
  return {
    context,
    worker,
    extensionId,
    managerUrl: `chrome-extension://${extensionId}/pages/manager.html`,
    popupUrl: `chrome-extension://${extensionId}/pages/popup.html`,
    async close() {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

export async function openPages(context, base, names) {
  const pages = [];
  for (const name of names) {
    const page = await context.newPage();
    await page.goto(`${base}/${name}`);
    pages.push(page);
  }
  return pages;
}

export async function openManager(ext, hash = 'sessions') {
  const page = await ext.context.newPage();
  await page.goto(`${ext.managerUrl}#${hash}`);
  await page.waitForSelector('#view');
  return page;
}
