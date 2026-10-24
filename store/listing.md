# Store listing text (Chrome Web Store and Microsoft Edge Add-ons)

> Name: "Tabmoor" (no match found in the Chrome Web Store data on 2026-10-24; not a formal trademark search). Check again in both stores right before submitting. To rename, change `extName` and `extShortName` in `src/_locales/en/messages.json` and this file.

## Name (max 75 characters)
Tabmoor: Tab & Session Manager with Backups

## Short description (max 132 characters, this is also the manifest description)
Save tabs and windows as sessions, search them, and restore safely. Everything stays on your device, with automatic backups.

## Category
Productivity (Chrome Web Store) / Productivity (Edge Add-ons)

## Detailed description

Save your open tabs, find them again, and bring them back safely.

Tabmoor turns a messy window into a saved session. Restore it whenever you like, in one click.

**Built so you do not lose your tabs**
- Automatic backups: compressed, checked and read back to prove they work. If one ever fails, you are told.
- Deleted sessions go to a trash for 30 days, and every risky change is backed up first.
- Auto-save keeps a rolling copy of everything that is open, so a crash or a stray "close window" costs you minutes, not hours.
- Undo for removed tabs and deleted sessions.

**Restore big sessions safely**
- Tabs open in small batches and load only when you look at them, which keeps a big restore light on your browser.
- Tab groups, pinned tabs and tab order come back as they were.
- Open the whole session, restore it into the current window, or click a single tab.
- If the extension updates while unloaded tabs are open, it reopens them.

**Find things fast**
- Search across the titles and addresses of every saved tab, with matches highlighted.
- Sort by newest, recently opened, name or size. Rename sessions with one click.
- Drag tabs between sessions, reorder them, or drag in tabs from your open window. Tabs you have already saved are marked.
- Remove duplicate tabs from a session in two clicks, or refresh a session with the tabs of the current window (undo included).

**New, free during early access** (everyone who installs during early access keeps these free for good)
- Workspaces: keep "Work" and "Personal" as separate sets of windows and switch between them in one click. Switching saves where you were first, then closes the old tabs; pinned tabs stay.
- Sync between your computers through your own cloud folder (OneDrive, Dropbox, Google Drive). No Tabmoor account or server. Optional passphrase encryption, so the cloud service cannot read your tabs.
- Timeline: what you had open, going back 30 days, grouped by day.
- Tags, colours and notes on sessions, with filtering by tag.

**Yours to keep**
- Import from a plain list of links (including OneTab-style text exports) or a bookmarks file.
- Export any session, or everything, as JSON, text, Markdown or a bookmarks file. The bookmarks file can be imported into your browser's bookmarks.
- No account, no servers, no tracking. Sessions and backups stay on your device (sync, if you switch it on, writes only to the folder you choose). Incognito windows are never read.

**Shortcuts**
- Alt+Shift+S: save the current window. Alt+Shift+M: open the manager. Change them any time in your browser's shortcut settings.

Works in Chrome and Microsoft Edge.

## Single purpose statement (Chrome Web Store, Privacy practices tab)
Save the user's open browser tabs and windows as named sessions that can be searched, backed up and restored.

## Permission justifications
| Permission | Why it is needed |
|---|---|
| `tabs` | Reads the address and title of open tabs so they can be saved, and opens, activates and closes tabs when the user restores a session or chooses "Save & close tabs". |
| `tabGroups` | Saves tab group names, colours and membership, and recreates the groups when a session is restored. |
| `unlimitedStorage` | Sessions and versioned backups are kept in local browser storage. Large collections plus backups can exceed the default quota, and losing data to a full quota would defeat the purpose. |
| `alarms` | Schedules the periodic auto-save, the backup check and the cleanup of old trash while the background service worker is asleep. |
| `favicon` | Shows each saved tab's site icon in the manager, using the browser's own icon cache. No network request is made by the extension. |

No host permissions are requested, and the extension does not read page content.

## Data usage disclosures (Chrome Web Store, Privacy practices tab)
- Data collected by the developer: none. All data stays on the user's device.
- The extension handles "web history" (the addresses of saved tabs) locally, only to provide its single purpose.
- Not sold, not used for anything unrelated to the single purpose, not used for credit or lending decisions. Tick all three certification boxes.
- Remote code: none. All code ships inside the package.

## Promotional text for the Edge Add-ons "What's new / notes for certification"
Everything runs locally. To test: open several tabs, click the toolbar icon, choose "Save this window", close the tabs, then open the manager (Alt+Shift+M) and press Restore.

## Screenshots (1280x800) and promo images, in `store/screenshots/`
1. `1-sessions.png` Sessions with tab groups
2. `2-search.png` Search with highlighted matches
3. `3-drag-and-drop.png` Open tabs panel and drag and drop
4. `4-backups.png` Verified backups
5. `5-popup.png` The popup
6. `6-workspaces.png` Workspaces (early access)
7. `7-timeline.png` Timeline (early access)
8. `8-sync.png` Sync through your own cloud folder (early access)

The Chrome Web Store shows at most 5 screenshots: use 1, 6, 7, 8 and 2. Edge Add-ons allows up to 10.
- `promo-small-440x280.png` small promo tile, `promo-marquee-1400x560.png` marquee

Regenerate 1-5 with `npm run build && node scripts/screenshots.mjs`, and 6-8 with `node test/manual/ui-review.mjs <folder>` (copy the light versions). They use made-up sample data only.

## Pricing (early access)
- Everything is free. The four features marked "early access" (workspaces, folder sync, timeline, tags/colours/notes) are free for everyone who installs during early access, permanently: Tabmoor records the install date on the user's device.
- Planned for later (not built): after early access ends, those four become a Pro upgrade for new users only, about $7.99 one-time. Set the early-access end date (90 days after the store launch) before building that version.
- A reinstall resets the locally stored install date; early users who reinstall could lose the grandfathering. Mention "reinstalling resets early-access status" only if you add a key-based way to restore it.
- Optional "Buy me a coffee" link in Settings: build with `node scripts/build.mjs --coffee-url https://buymeacoffee.com/YOU`.

## Note on sync (fill in after your test step 20)
If sync keeps running after a browser restart, say "syncs automatically every few minutes". If it pauses, say "after the browser restarts, click Resume sync once". Both behaviours are built in.
