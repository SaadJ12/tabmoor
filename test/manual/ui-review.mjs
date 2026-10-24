// Renders the manager with made-up sessions (tags, colours, notes, a timeline) in light and dark,
// for a design review. Run `npm run build` first.
//   node test/manual/ui-review.mjs <out-folder>
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../e2e/helpers.js';

const out = process.argv[2] || 'ui-review';
mkdirSync(out, { recursive: true });
const ext = await launch();
try {
  const page = await ext.context.newPage();
  await page.goto(`chrome-extension://${ext.extensionId}/pages/manager.html#sessions`);
  await page.waitForSelector('#view');
  const seeded = await page.evaluate(async () => {
    const { openStore } = await import('/lib/storage.js');
    const { makeSession, makeTab } = await import('/lib/model.js');
    const store = await openStore();
    const tabs = (list) => list.map(([url, title]) => makeTab({ url, title }));
    const now = Date.now();
    const a = makeSession({ name: 'Trip to Lisbon', now: now - 2 * 3600e3, windows: [{ tabs: tabs([['https://example.com/flights', 'Flights to Lisbon'], ['https://example.com/hotel', 'Hotel near Alfama'], ['https://example.com/tram', 'Tram 28 guide']]) }] });
    a.tags = ['travel', 'personal']; a.color = 'orange'; a.note = 'Book the hotel before Friday. Compare the two flight times.';
    const b = makeSession({ name: 'Q4 report research', now: now - 26 * 3600e3, windows: [{ tabs: tabs([['https://example.com/sales', 'Sales dashboard'], ['https://example.com/budget', 'Budget 2026'], ['https://example.com/notes', 'Meeting notes']]) }] });
    b.tags = ['work']; b.color = 'blue';
    const c = makeSession({ name: 'Recipes', now: now - 4 * 86400e3, windows: [{ tabs: tabs([['https://example.com/soup', 'Lentil soup'], ['https://example.com/bread', 'No-knead bread']]) }] });
    c.tags = ['personal'];
    const autos = [];
    for (const [hoursAgo, n] of [[0.2, 6], [1.3, 5], [5, 7], [27, 4], [50, 9], [80, 3]]) {
      autos.push(makeSession({ name: `Auto-save, ${new Date(now - hoursAgo * 3600e3).toLocaleString()}`, source: 'auto', now: now - hoursAgo * 3600e3, windows: [{ tabs: tabs(Array.from({ length: n }, (_, i) => [`https://example.com/${hoursAgo}/${i}`, `Page ${i + 1}`])) }] }));
    }
    await store.putSessions([a, b, c, ...autos]);
    return (await store.listAllSessions()).length;
  });
  console.log('seeded', seeded);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`chrome-extension://${ext.extensionId}/pages/manager.html#sessions`);
    await page.reload();
    await page.waitForSelector('.card');
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.screenshot({ path: join(out, `tabmoor-sessions-${scheme}.png`) });
    await page.click('.card:first-of-type details.menu summary');
    await page.click('text=Tags, colour and note…');
    await page.waitForSelector('.details-editor');
    await page.screenshot({ path: join(out, `tabmoor-editor-${scheme}.png`) });
    await page.goto(`chrome-extension://${ext.extensionId}/pages/manager.html#autosaves`);
    await page.reload();
    await page.waitForSelector('.day-head');
    await page.screenshot({ path: join(out, `tabmoor-timeline-${scheme}.png`), fullPage: true });
    if (scheme === 'light') {
      await page.evaluate(async () => {
        const { openStore } = await import('/lib/storage.js');
        const store = await openStore();
        const all = await store.listAllSessions();
        const trip = all.find((x) => x.name === 'Trip to Lisbon');
        const q4 = all.find((x) => x.name === 'Q4 report research');
        trip.workspace = true; q4.workspace = true;
        await store.putSessions([trip, q4]);
        await store.setMeta('activeWorkspace', { id: q4.id, windowIds: [] });
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('review', { create: true });
        await store.setMeta('syncFolder', dir);
        await store.setMeta('deviceName', 'Home laptop');
        await store.setMeta('syncStatus', { at: Date.now() - 120000, ok: true, problems: [], devices: [{ name: 'Office PC', writtenAt: Date.now() }] });
      });
    }
    await page.goto(`chrome-extension://${ext.extensionId}/pages/manager.html#workspaces`);
    await page.reload();
    await page.waitForSelector('.view-head');
    await page.screenshot({ path: join(out, `tabmoor-workspaces-${scheme}.png`) });
    await page.goto(`chrome-extension://${ext.extensionId}/pages/manager.html#settings`);
    await page.reload();
    await page.waitForSelector('text=Sync between your computers');
    await page.screenshot({ path: join(out, `tabmoor-settings-${scheme}.png`) });
  }
  console.log('written to', out);
} finally {
  await ext.close();
}
