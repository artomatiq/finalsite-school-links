# Finalsite School Links

A Chrome extension (Manifest V3) for district web teams that manage many school sites in the Finalsite CMS. Open a ServiceNow ticket, press **Alt+Shift+F**, and the popup reads the ticket's location field, works out which school it refers to, and lists that school's Finalsite admin links: site page, School Improvement Plan page, Title I page, resources folder and gallery. Finding the right page goes from minutes of manual navigation to seconds.

## How it works

- **Location detection:** a content script reads the location from the open ServiceNow ticket (classic forms and the newer Workspace UI).
- **Fuzzy school matching:** names are normalized, abbreviations are expanded (`ES` → elementary, `Rd` → road, `Mt` → mount), stop words are dropped, and candidates are scored by word overlap. School level (elementary, middle, high) only breaks ties or rules out a wrong match.
- **Aliases:** non-school locations such as district offices map to the district site, and matches a user saves by hand are stored with `chrome.storage` and take precedence.
- **Link list:** each school's links come from `master_school_urls.json`.

## Setup

1. Replace `master_school_urls.json` with your district's schools and Finalsite admin URLs. The file in this repo is **sample data** with made-up schools and `example.org` links.
2. Set `DISTRICT` in `popup.js` to your district's name.
3. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and select this folder.

## Tech

JavaScript · Chrome Extensions (Manifest V3) · `chrome.scripting` · `chrome.storage` · HTML/CSS
