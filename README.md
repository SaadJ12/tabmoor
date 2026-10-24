# Tabmoor

A local-first tab and session manager for Chrome and Edge. It is built around the problems that reviewers of the existing tools report most: saved tabs that vanish, backups that silently do not run, browsers that crash when a large session is restored, and click-heavy workflows.

> About the name: "Tabmoor" (to moor is to anchor) was chosen because the obvious tab-manager names already have listings. On 2026-10-24 it had no match in the Chrome Web Store data (StoreTally) and none found on the web, but that was not a formal trademark search. Check the store again right before uploading. To rename, change `extName` and `extShortName` in `src/_locales/en/messages.json`.

## What was and was not proven about restoring
- **Proven:** lazy placeholders stay unloaded until their tab is shown, in a real, non-automated Edge window with **12** tabs (`test/manual/lazy-restore-real-edge.mjs`).
- **Proven, but a different thing:** a batched restore of a large session (150 tabs once, 60 by default now) completes without errors in the Playwright tests. Playwright makes every tab look visible, so in those runs all pages loaded at once. They say nothing about lazy loading or memory.
- **Not measured:** the memory saving of lazy loading, and behaviour with hundreds of tabs. The design reasoning (unloaded pages use no memory) is sound but is not a measurement.
- Full list of the gaps this product targets, with evidence and status: `GAPS.md`.

## Status
Version 0.1.0, feature complete for a first release, not yet published. Free, with no licensing code. Workspaces, folder sync, the 30-day timeline and tags/colours/notes are "early access": free for good for everyone who installs during the first 90 days (the install date is recorded on the device). See "Roadmap" for the planned Pro step.

## What it does
- **Sessions.** Save the current window or all windows (tabs, order, pinned state, tab groups). Optional "save and close tabs" (pinned tabs stay open).
- **Safe restore.** New window or current window, or a single tab. Tabs open in throttled batches as light placeholder pages that load when first shown; the active tab loads immediately. Groups and pinned tabs are recreated. Runs in the service worker so closing the popup cannot cut a restore short.
- **Never lose data.** Soft-delete trash (30 days), undo for deleted sessions and removed tabs, rolling auto-saves, and versioned gzip snapshots that are checksummed and read back after writing. A failed backup is reported in the popup and manager. A safety snapshot is taken before destructive changes and before restoring a backup.
- **Find and organise.** Multi-word search over titles and addresses with highlighting, six sort orders, inline rename, drag and drop between sessions, drag from the open-tabs panel (tabs you already saved are marked), duplicate removal, and "Replace with this window's tabs" to refresh a session in one click (with undo).
- **Import and export.** JSON (lossless), OneTab-style text, bookmarks HTML, plain link lists; export to JSON, text, Markdown and bookmarks HTML.
- **Privacy.** No account, no network requests, no analytics, no host permissions. Incognito windows are never read.

## Development
Requires Node 20 or newer. Windows, macOS and Linux work for unit tests; the end-to-end tests need a Chromium-based browser (see below).

```bash
npm install        # dev dependencies only (fake-indexeddb, playwright, fflate)
npm test           # unit tests, no browser needed
npm run build      # copies src/ to dist/; load dist/ as an unpacked extension
npm run test:e2e   # end-to-end tests in a real browser (builds first)
npm run package    # runs policy checks and writes release/tabmoor-<version>.zip
node scripts/screenshots.mjs   # regenerates store/screenshots/ from sample data
```

Load `dist/` through `chrome://extensions` (Developer mode, "Load unpacked").

### End-to-end tests
They use Playwright. On Windows they use the installed Microsoft Edge by default (Playwright's own Chromium needs a newer Visual C++ runtime than some machines have); elsewhere Playwright's Chromium. Override with `E2E_CHANNEL=chromium|chrome|msedge`, and set `E2E_HEADED=1` to watch.

Playwright makes every tab look visible, so lazy placeholders load immediately in those tests. The real behaviour (placeholders stay unloaded until their tab is shown) is checked separately by `node test/manual/lazy-restore-real-edge.mjs` on Windows with Edge installed; it drives the browser over raw CDP without Playwright. Last result: 11 of 12 restored tabs stayed placeholders with their saved titles, and activating one loaded only that page.

## Layout
- `src/lib/` storage, backups, capture, restore, import/export, search and edit actions (no UI; unit tested with a fake `chrome` API)
- `src/background/` service worker (alarms, shortcuts, restore handler)
- `src/pages/` popup, manager page and the lazy-restore placeholder
- `test/unit/`, `test/e2e/`, `test/manual/`
- `store/` listing text, privacy policy, upload checklist, manual test plan, screenshots
- `scripts/` build, icons, packaging and screenshot scripts

## Design notes
- Manifest V3, ES modules loaded directly (no bundler, no remote code). Permissions: `tabs`, `tabGroups`, `unlimitedStorage`, `alarms`, `favicon`.
- Data lives in IndexedDB (`sessions`, `snapshots`, `settings`). The service worker keeps no state in memory.
- Sessions hold windows, tabs and tab groups. A lazy placeholder tab is unwrapped to its real address when saved, so a saved session never contains placeholder URLs.
- The lazy placeholder only navigates to `http(s)` addresses.

## Known limits
- **Extension updates close unloaded placeholder tabs, and the extension reopens them.** Placeholders are extension pages, which a browser closes when the extension reloads or updates. The service worker remembers which restored tabs are still unloaded; after an update it reopens the ones that vanished (in their window, or a new one), skips any whose address is already open, and forgets the list on browser startup so the browser's own session restore never creates duplicates. Verified with a forced reload in real Edge (12 of 12 tabs back). Not verified: a genuine store auto-update, and branded Chrome.
- Memory savings from lazy restore follow from unloaded pages and were verified functionally, but have not been benchmarked against real heavy sites.
- Sync works through a folder the user chooses (each computer writes its own file; newest change wins per session; tombstones for sessions deleted for good; optional AES-GCM passphrase). It is not tested yet with a real cloud folder, after a browser restart, or between two real computers. After a restart the browser may ask for folder permission again ("Resume sync").
- Edge and Chrome behaviour was tested on Edge 156 automatically; Chrome should behave the same but has not been run here. Use `store/TESTING.md`.
- Session Buddy and Toby imports are not supported: their export formats could not be verified. Their bookmarks or text exports work.

## Roadmap (not built)
Deliberately left for after launch, to be driven by real reviews: Session Buddy and Toby importers (their export formats could not be verified, and a guess would produce broken imports), a Firefox version, automatic tab grouping, a tab suspender, duplicate warnings while saving, Vivaldi stacked-tab support. Saving to the browser's bookmarks is already covered without a new permission: export a session as a bookmarks file and import it through the browser's bookmark manager.

Planned Pro step (not built): after early access ends (90 days after the store launch), workspaces, sync, the timeline and tags become a one-time Pro upgrade (about $7.99) for new installs only. Notes for building it:
- Early users are recognised by the install date stored on each computer. A person who adds a second computer after day 90 would lose the features there, so the gate should use the earliest install date among that user's synced computers (share it in the sync file).
- Chrome has no built-in payments: reuse Saykey's offline key system, sold through Paddle (Stripe, PayPal and itch.io sales are not available from Pakistan).
- Not measured: manager speed with a full timeline (about 90 auto-saves of 100 tabs each).

## Licence
Proprietary for now. See `LICENSE`.
