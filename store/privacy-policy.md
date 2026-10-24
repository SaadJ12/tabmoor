# Privacy policy

Last updated: 2026-10-25

This policy covers the browser extension currently named Tabmoor ("the extension").

## Summary
The extension does not collect, send, sell or share any of your data. Everything it stores stays on your device, unless you switch on folder sync, which writes to a folder you choose.

## What the extension handles
- **Tabs you choose to save, and auto-saves.** The addresses and titles of open tabs, tab group names and colours, and whether a tab is pinned. This is needed to save and restore your sessions.
- **Backups.** Compressed copies of your saved sessions.
- **Tags, colours and notes** you add to sessions, and which sessions you use as workspaces.
- **Settings.** Your preferences, such as how often to auto-save.
- **Install date.** The date you first installed the extension, kept on your device, so that features promised free during early access stay free for you.

## Where it is stored
In your browser's local storage on your device (IndexedDB, plus the browser's local storage for display preferences such as the sort order). There are no accounts and no Tabmoor servers.

## Folder sync (optional, off until you set it up)
If you choose a folder for sync, the extension writes one file per computer into that folder, containing your saved sessions and workspaces (not auto-saves), and reads the files of your other computers. If the folder is inside a cloud drive such as OneDrive, Dropbox or Google Drive, that service will copy the files under its own terms; the extension itself sends nothing anywhere. If you set a passphrase, the files are encrypted (AES-256-GCM) before they are written, so the cloud service cannot read your tabs; the passphrase is stored only on your device. You can stop syncing at any time; the files in the folder are left for you to keep or delete.

## What it does not do
- It does not read page content.
- It does not read incognito windows.
- It does not use analytics, advertising or tracking of any kind.
- It does not make network requests of its own. Restoring a tab loads the page you saved, exactly as if you had opened it yourself. Site icons come from your browser's own icon cache.

## Permissions
The permissions it requests (tabs, tabGroups, unlimitedStorage, alarms, favicon) are used only for the features described above.

## Your control
You can export or delete any session at any time inside the extension. Removing the extension deletes its stored data. Exported files are saved where you choose and are your responsibility.

## Changes
If this policy changes, the new version will be published at the same address with a new date.

## Contact
[Add your support email address here before submitting.]
