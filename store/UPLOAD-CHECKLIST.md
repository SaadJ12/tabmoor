# Upload checklist

Do these steps yourself. Nothing has been published or submitted for you.

## Before uploading
- [ ] Decide the final name. Search both stores for it, then update `extName` in `src/_locales/en/messages.json` and the headings in `store/listing.md`.
- [ ] Pick the licence you want and replace `LICENSE` (it is "all rights reserved" for now).
- [ ] Host `store/privacy-policy.md` at a public address (for example GitHub Pages or a simple page on your website) and add your support email to it. Both stores ask for the address.
- [ ] Run `npm install` then `npm run package`, which writes `release/tabanchor-<version>.zip`.
- [ ] Do the manual tests in `store/TESTING.md` in your own Chrome and Edge.

## Chrome Web Store
1. Sign in to the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) (a one-time registration fee applies; check the current amount).
2. New item, upload the zip.
3. Store listing tab: copy the name, short description and detailed description from `store/listing.md`, choose the category, language, add the screenshots and promo tile from `store/screenshots/`, and the 128x128 icon is already in the package.
4. Privacy practices tab: paste the single purpose statement and permission justifications, answer the data usage questions as in `store/listing.md`, add the privacy policy address.
5. Distribution: public, all regions (or your choice). Submit for review.

## Microsoft Edge Add-ons
1. Sign in to [Partner Center, Edge program](https://partner.microsoft.com/dashboard/microsoftedge/overview) (registration is free).
2. Create a new extension, upload the same zip.
3. Fill in the listing from `store/listing.md`, add the screenshots, privacy policy address and support contact.
4. In "Notes for certification" paste the test steps from `store/listing.md`.
5. Submit.

## After approval
- [ ] Install the published version and run the quick tests again.
- [ ] Tell me what the stores said (approval, or any rejection reason), and what users report, so I can iterate.
- [ ] Keep an eye on early reviews: data loss, crashes and "it did nothing" are the issues to fix first.
