// Generates the store screenshots and promo tiles from the real extension UI, using made-up
// sample data (example.* addresses only). Needs the e2e setup (Playwright + Edge or Chromium).
//   npm run build && node scripts/screenshots.mjs
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, launch, openManager, startServer } from '../test/e2e/helpers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'store', 'screenshots');
mkdirSync(outDir, { recursive: true });

const DAY = 86400000;
const now = Date.now();
let n = 0;
const tab = (title, host, path, extra = {}) => ({ id: `t${++n}`, url: `https://${host}/${path}`, title, pinned: false, active: false, groupId: null, ...extra });

const sessions = [
  {
    id: 's1',
    name: 'Trip to Lisbon',
    createdAt: now - 2 * 3600e3,
    updatedAt: now - 2 * 3600e3,
    windows: [
      {
        tabs: [
          tab('Lisbon travel guide: neighbourhoods and tips', 'guide.example.com', 'lisbon', { groupId: 'g1', active: true }),
          tab('Best pastel de nata bakeries', 'food.example.org', 'lisbon-bakeries', { groupId: 'g1' }),
          tab('Tram 28 route map', 'transit.example.com', 'tram-28', { groupId: 'g1' }),
          tab('Hotel Alfama: rooms and rates', 'stay.example.com', 'alfama'),
          tab('Flights LIS: compare fares', 'flights.example.net', 'lis'),
          tab('Day trip to Sintra', 'guide.example.com', 'sintra', { groupId: 'g2' }),
          tab('Pena Palace tickets', 'tickets.example.org', 'pena', { groupId: 'g2' }),
        ],
      },
    ],
    groups: [
      { id: 'g1', title: 'City', color: 'blue', collapsed: false },
      { id: 'g2', title: 'Day trips', color: 'green', collapsed: false },
    ],
  },
  {
    id: 's2',
    name: 'Quarterly report research',
    createdAt: now - 26 * 3600e3,
    updatedAt: now - 26 * 3600e3,
    lastOpenedAt: now - 3600e3,
    windows: [
      {
        tabs: [
          tab('Market sizing worksheet', 'sheets.example.com', 'q3-market'),
          tab('Competitor pricing, July to September', 'research.example.org', 'pricing-q3'),
          tab('Customer interviews: summary notes', 'docs.example.com', 'interviews'),
          tab('Revenue dashboard', 'dash.example.net', 'revenue'),
        ],
      },
    ],
    groups: [],
  },
  {
    id: 's3',
    name: 'Learning Rust',
    createdAt: now - 4 * DAY,
    updatedAt: now - 4 * DAY,
    windows: [
      {
        tabs: [
          tab('The Book: ownership explained', 'learn.example.dev', 'ownership'),
          tab('Error handling patterns', 'learn.example.dev', 'errors'),
          tab('Async basics', 'learn.example.dev', 'async'),
          tab('Crate docs: serde', 'docs.example.dev', 'serde'),
          tab('Exercises, week 3', 'practice.example.dev', 'week-3'),
        ],
      },
    ],
    groups: [],
  },
  {
    id: 's4',
    name: 'Home renovation ideas',
    createdAt: now - 9 * DAY,
    updatedAt: now - 9 * DAY,
    windows: [
      {
        tabs: [
          tab('Kitchen layouts for small spaces', 'homes.example.com', 'kitchens'),
          tab('Paint colour picker', 'paint.example.org', 'picker'),
          tab('Contractor quotes comparison', 'quotes.example.net', 'compare'),
        ],
      },
    ],
    groups: [],
  },
];

build();
const server = await startServer();
const ext = await launch();
const shot = async (page, name) => {
  await page.evaluate(() => document.getElementById('toasts')?.remove());
  await page.screenshot({ path: join(outDir, name), type: 'png' });
  console.log('wrote', name);
};

try {
  const context = ext.context;
  const manager = await openManager(ext);
  await manager.setViewportSize({ width: 1280, height: 800 });
  await manager.emulateMedia({ colorScheme: 'light' });
  await manager.setInputFiles('#file', [{ name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'tabanchor', schema: 1, sessions })) }]);
  await manager.waitForFunction(() => document.querySelectorAll('.card').length === 4);

  // Some open tabs for the side panel, and a few backups.
  for (const [name, title] of [['guide', 'Lisbon travel guide'], ['hotels', 'Hotel Alfama: rooms and rates'], ['flights', 'Flights LIS: compare fares']]) {
    const p = await context.newPage();
    await p.goto(`${server.base}/${name}`);
  }
  await manager.bringToFront();
  await manager.click('nav >> text=Backups');
  await manager.click('text=Back up now');
  await manager.waitForSelector('.row-item');

  // 1. Sessions with one expanded.
  await manager.click('nav >> text=Sessions');
  await manager.locator('.card .toggle').first().click();
  await manager.waitForSelector('.group-head');
  await shot(manager, '1-sessions.png');

  // 2. Search.
  await manager.fill('#search', 'pricing');
  await manager.waitForSelector('.tab mark');
  await shot(manager, '2-search.png');
  await manager.fill('#search', '');

  // 3. Open tabs panel (drag and drop).
  await manager.click('#toggle-open');
  await manager.locator('.card .toggle').nth(1).click();
  await manager.waitForSelector('#open-panel .tab');
  await shot(manager, '3-drag-and-drop.png');
  await manager.click('#toggle-open');

  // 4. Backups.
  await manager.click('nav >> text=Backups');
  await manager.waitForSelector('.row-item');
  await shot(manager, '4-backups.png');

  // 5. Popup, framed on a 1280x800 canvas.
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 520 });
  await popup.goto(ext.popupUrl);
  await popup.waitForSelector('#list .row');
  const popupPng = (await popup.screenshot({ type: 'png' })).toString('base64');
  const frame = await context.newPage();
  await frame.setViewportSize({ width: 1280, height: 800 });
  await frame.setContent(`<!doctype html><body style="margin:0;height:800px;display:grid;place-items:center;background:linear-gradient(135deg,#1d4ed8,#0f766e);font-family:system-ui,sans-serif">
    <div style="display:flex;align-items:center;gap:64px;color:#fff">
      <div style="max-width:460px"><div style="font-size:46px;font-weight:700;line-height:1.1">Save your tabs.<br>Never lose them.</div>
      <p style="font-size:20px;opacity:.9;line-height:1.5">One click to save a window. Automatic backups. Everything stays on your device.</p></div>
      <img src="data:image/png;base64,${popupPng}" style="width:380px;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.45)"></div></body>`);
  await shot(frame, '5-popup.png');

  // Promo tiles.
  const iconB64 = readFileSync(join(root, 'src', 'icons', 'icon-128.png')).toString('base64');
  const tile = async (w, h, name, big) => {
    const p = await context.newPage();
    await p.setViewportSize({ width: w, height: h });
    await p.setContent(`<!doctype html><body style="margin:0;width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center;gap:${big ? 40 : 22}px;background:linear-gradient(135deg,#1d4ed8,#0f766e);color:#fff;font-family:system-ui,sans-serif">
      <img src="data:image/png;base64,${iconB64}" style="width:${big ? 160 : 96}px;height:${big ? 160 : 96}px">
      <div><div style="font-size:${big ? 72 : 40}px;font-weight:800">TabAnchor</div><div style="font-size:${big ? 30 : 17}px;opacity:.92;margin-top:6px">Tab &amp; session manager<br>with automatic backups</div></div></body>`);
    await shot(p, name);
    await p.close();
  };
  await tile(440, 280, 'promo-small-440x280.png', false);
  await tile(1400, 560, 'promo-marquee-1400x560.png', true);
} finally {
  await ext.close();
  await server.close();
}
