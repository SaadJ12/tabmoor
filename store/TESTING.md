# Manual test plan (about 30 minutes, in Chrome and again in Edge)

Automated tests already cover the logic and the main flows (`npm test`, `npm run test:e2e`). These checks are for what a robot cannot judge: how it feels and how it behaves in your real browser with your real tabs.

## Install
1. Run `npm install` and `npm run build`.
2. Open `chrome://extensions` (or `edge://extensions`), turn on Developer mode, choose "Load unpacked", and pick the `dist` folder.
3. Pin the extension to the toolbar.

## Checks
| # | Do this | Expect |
|---|---|---|
| 1 | Open 5 to 10 real sites in one window, click the icon, "Save this window" | A toast or message says how many tabs were saved; the session shows in the popup list |
| 2 | Open the manager (Alt+Shift+M) | Your session is listed with the right number of tabs; expand it to see titles, addresses and site icons |
| 3 | Close all those tabs, then press Restore | A new window opens with all tabs in the original order; only the first tab loads at once, the others load when you click them |
| 4 | Put two tabs in a tab group and pin one, save, close, restore | The group (name, colour) and the pinned tab come back |
| 5 | Save a session with 100+ tabs (open a bookmarks folder, or import a list) then restore it | The browser stays responsive and does not freeze |
| 6 | Search for a word from a tab title | Only matching tabs show, with highlights |
| 7 | Remove a tab with the cross, then press Undo in the message | The tab is back in the same place |
| 8 | Delete a session, then Undo; delete it again and check the Trash | It is in the Trash and can be put back |
| 9 | Drag a tab from one session to another; open "Open tabs" and drag a tab into a session | The tab moves or is added |
| 10 | Backups, "Back up now", then "Verify" | "This backup is intact" |
| 11 | Click the icon with Save & close tabs | The tabs close, pinned tabs stay, and the manager stays open |
| 12 | Wait about 10 minutes with tabs open, then look at Timeline | An auto-save appears under "Today" (only if the tabs changed) |
| 13 | Restart the browser, open the manager | Everything is still there |
| 14 | Settings: change the theme, change auto-save interval | Applied at once; the theme follows the system by default |
| 15 | Open an incognito window (allow the extension there only if you want to test it) and use Save | Incognito tabs are not saved |

## New in this version (early access)
| # | Do this | Expect |
|---|---|---|
| 16 | On a session, ⋯ > "Tags, colour and note…", add tags `work, urgent`, pick a colour, write a note, Save | The card shows a coloured edge, the tags and the note; the tag bar above the list filters by tag; search finds the note's words |
| 17 | Workspaces > "New from this window", name it Work. Open a second window with other sites and make it "Personal" | Both are listed; the one you made last says Active |
| 18 | Press Switch on Work | Your Personal tabs are saved and closed, Work opens; pinned tabs stay open. "Switch back" in the message returns you |
| 19 | Settings > Sync > "Choose a folder…", pick a folder inside OneDrive (or Dropbox / Google Drive) | "Last synced just now"; a file named `tabmoor-sync-….json` appears in that folder |
| 20 | **Restart the browser**, wait 5 minutes, open Settings | Either it synced by itself, or it says "Paused" with a "Resume sync" button. Please tell me which: this decides how the listing describes sync |
| 21 | On a second computer (or a second browser profile), install Tabmoor, choose the **same** cloud folder | Sessions from the first computer appear within a few minutes; a session saved on the second shows up on the first |
| 22 | Set a passphrase on one computer only | The other one reports that the passphrase does not match; nothing is lost. Set the same passphrase there and it syncs again |
| 23 | Delete a session, empty the trash, sync both computers | On the other computer it moves to the trash (not deleted outright) and does not come back on the first |
| 24 | In File Explorer, right-click the other computer's `tabmoor-sync-….json` in the OneDrive folder, choose "Free up space", then "Sync now" | Sync finishes; Settings lists that one file as "could not be opened yet"; nothing is lost |
| 25 | Restart the browser, then press Switch on another workspace | The message says your other windows were left open and not saved into the old workspace (Tabmoor cannot tell which windows belonged to it after a restart) |

## What to send me
For anything odd: the steps, the browser and version, what you expected, and what happened. A screenshot helps. If the manager shows a red notice or the Backups page shows a "Last background error", copy that text.
