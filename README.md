# TabAnchor (working name)

A local-first tab and session manager for Chrome and Edge. It is built around the problems reviewers of the existing tools report most: lost saved tabs, backups that silently fail, browsers crashing when a large session is restored, and click-heavy workflows.

> The name "TabAnchor" is a placeholder. Every obvious tab-manager name already has a listing, so check availability in the store before publishing and change `extName` in `src/_locales/en/messages.json`.

## Status
Work in progress, version 0.1.0. Not yet published.

## Principles
- Everything stays on the device. No account, no servers, no analytics.
- Nothing is permanently deleted without a recoverable copy: deleted sessions go to a trash, and versioned backups are kept automatically.
- Restoring a large session must not crash the browser: tabs are opened in throttled batches and load lazily.
- Minimal permissions, no host permissions.

## Development
Requires Node 20 or newer.

```bash
npm install        # dev dependencies only
npm test           # unit tests
npm run build      # copies src/ to dist/ (load dist/ as an unpacked extension)
npm run test:e2e   # end-to-end tests in a real Chromium
npm run package    # builds release/<name>-<version>.zip for the stores
```

Load `dist/` through `chrome://extensions` (Developer mode, "Load unpacked").

## Layout
- `src/lib/` storage, backups, import/export, restore and search logic (no UI)
- `src/background/` service worker (alarms, shortcuts)
- `src/pages/` popup, manager page and the lazy-restore placeholder
- `test/unit/` Node tests; `test/e2e/` browser tests
- `store/` listing text, privacy policy and the upload checklist
- `scripts/` build, icon and packaging scripts

## Licence
Proprietary for now. See `LICENSE`.
