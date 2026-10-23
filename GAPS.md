# Gaps this product targets (as of 2026-10-24)

Source of every gap: reviews of existing tab managers on the Chrome Web Store (fetched 2026-10-23, first page of about 10 reviews each, per-review star ratings not shown) plus competitor blog posts, which are biased. Status words: **filled** (built and tested), **partly filled**, **open**.

A design gap counts as filled when the feature exists and is tested. It only counts as filled in the market once real users choose the product; that is unproven (no users, no revenue evidence).

| Gap | Source | Status | Evidence |
|---|---|---|---|
| Saved tabs vanish without notice | OneTab review 2026-10-18 ("got rid of all my saved tabs"); Workona review 2026-09-08 ("killed 50+ open tabs ... without possibility to recover") | Filled | Trash with undo, versioned backups, auto-saves. Unit tests `storage`, `backup`, `actions`; browser tests "delete goes to the trash and can be undone", "backups: create, verify, lose data, restore" |
| Backups that silently do not run | Session Buddy review 2026-09-14 (user leaving because backups failed) | Filled | Every snapshot is checksummed and read back; failures are shown. Unit test "detects a corrupted snapshot"; browser test "scheduled backup alarm makes a verified snapshot" |
| Crash or RAM spike when restoring a big session | Session Buddy review 2026-10-19 | Partly filled | Batched, lazy restore built. Lazy behaviour proven with 12 tabs in a real Edge window; the memory saving was never measured; batched restore of 150 and 60 tabs ran through Playwright only (see README) |
| Placeholder tabs close when the extension updates | Found during our own testing (2026-10-23) | Filled | Recovery on update; verified with a forced reload in real Edge (12 of 12 tabs back); a genuine store update was not tested |
| No drag and drop into collections; click-heavy workflow | Session Buddy reviews 2026-10-12 and 2026-09-05 | Filled | Browser test "dragging a tab to another session moves it" |
| Sort by recently opened; "already saved" marker | Session Buddy reviews 2026-10-16 and 2026-09-10 | Filled | Unit tests `search` (sorts), browser test on the Open tabs panel badge |
| Replace a collection with the current tabs in one step | Toby review 2026-10-20 | Filled | Unit test "replaceWithCaptured ..."; browser test "Replace with this window ..." |
| Save sessions as Chrome bookmarks | OneTab review (request; developer said no) | Partly filled | Bookmarks-file export that the browser can import; no direct bookmark saving (would need a new permission) |
| Double-click to open a collection; option to close the manager after restore | Session Buddy review 2026-09-05 | Open (minor) | One-click Restore covers most of it. Not built |
| Cross-device sync | Workona review 2026-09-10 | Open, on purpose | Needs a server or the user's cloud; listed in the roadmap |
| Monthly fees and free-tier limits | Competitor blogs and a second-hand Reddit quote only | Not confirmed as a gap | None of the fetched reviews mention price; Tabmoor is free |
| Behaviour in branded Chrome | none | Open | Never run; the owner's test step (`store/TESTING.md`) |

## Not claimed
- Memory use, speed and behaviour with hundreds of tabs.
- Any revenue or install numbers.
