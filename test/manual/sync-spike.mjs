// Spike: can the service worker use a folder handle that the manager page stored in IndexedDB?
// Uses the browser's private file system (same handle API as a folder picked by the user).
//   npm run build && node test/manual/sync-spike.mjs
import { launch } from '../e2e/helpers.js';

const ext = await launch();
try {
  const page = await ext.context.newPage();
  await page.goto(ext.managerUrl);
  const pageSide = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('spike', { create: true });
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('spike', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('h');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction('h', 'readwrite');
      tx.objectStore('h').put(dir, 'dir');
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    return { showDirectoryPicker: typeof window.showDirectoryPicker, stored: true };
  });
  const workerSide = await ext.worker.evaluate(async () => {
    const out = {
      handleClass: typeof FileSystemDirectoryHandle,
      createWritable: typeof FileSystemFileHandle !== 'undefined' && typeof FileSystemFileHandle.prototype.createWritable,
    };
    try {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('spike', 1);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const dir = await new Promise((res, rej) => {
        const r = db.transaction('h').objectStore('h').get('dir');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      out.gotHandle = Boolean(dir);
      out.permission = typeof dir.queryPermission === 'function' ? await dir.queryPermission({ mode: 'readwrite' }) : 'no queryPermission';
      const file = await dir.getFileHandle('from-worker.json', { create: true });
      if (typeof file.createWritable === 'function') {
        const w = await file.createWritable();
        await w.write('{"hello":"from the service worker"}');
        await w.close();
        out.wrote = true;
      } else {
        out.wrote = 'createWritable missing in service worker';
      }
      out.readBack = await (await file.getFile()).text();
    } catch (err) {
      out.error = `${err.name}: ${err.message}`;
    }
    return out;
  });
  console.log(JSON.stringify({ pageSide, workerSide }, null, 2));
} finally {
  await ext.close();
}
