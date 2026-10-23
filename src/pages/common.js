// Small helpers shared by the popup and the manager page (DOM building, formatting, toasts).
import { openStore } from '../lib/storage.js';

let storePromise;
export function getStore() {
  storePromise ??= openStore();
  return storePromise;
}

// h('div', { class: 'x', onclick: fn, 'aria-label': 'y' }, 'text', childNode, [more])
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  const append = (child) => {
    if (child == null || child === false) return;
    if (Array.isArray(child)) child.forEach(append);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  };
  children.forEach(append);
  return el;
}

export function faviconUrl(pageUrl, size = 32) {
  if (!/^https?:\/\//i.test(pageUrl)) return null;
  return `${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}`;
}

export function favicon(pageUrl) {
  const src = faviconUrl(pageUrl);
  const img = h('img', { class: 'favicon', alt: '', width: 16, height: 16, loading: 'lazy' });
  if (src) {
    img.src = src;
    img.addEventListener('error', () => img.classList.add('favicon-missing'));
  } else {
    img.classList.add('favicon-missing');
  }
  return img;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const UNITS = [
  ['year', 365 * 24 * 3600e3],
  ['month', 30 * 24 * 3600e3],
  ['day', 24 * 3600e3],
  ['hour', 3600e3],
  ['minute', 60e3],
];

export function relativeTime(ts, now = Date.now()) {
  const diff = ts - now;
  for (const [unit, ms] of UNITS) {
    if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return 'just now';
}

export function formatDateTime(ts) {
  return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

// Toast with an optional action button (used for Undo). Announced to screen readers.
export function toast(message, { actionLabel, onAction, timeout = 7000 } = {}) {
  let region = document.getElementById('toasts');
  if (!region) {
    region = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(region);
  }
  const el = h('div', { class: 'toast' }, h('span', {}, message));
  const remove = () => el.remove();
  if (actionLabel && onAction) {
    el.append(
      h(
        'button',
        {
          class: 'toast-action',
          onclick: async () => {
            remove();
            await onAction();
          },
        },
        actionLabel,
      ),
    );
  }
  region.append(el);
  if (timeout) setTimeout(remove, timeout);
  return remove;
}

export function downloadText(filename, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
