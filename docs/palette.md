# The command palette and history

## The command palette

⌘T (new tab) and ⌘L (this tab), or a click on the address or New Tab, open the palette: a URL or
search, the open tabs, pages you visited before, and every browser action, fuzzy-matched. It is a
Rune overlay. The app menu and the palette share the actions in `packages/protocol/src/actions.ts`.

The command bar centres a five-row frame in the window. Filtering shortens the list without
moving the field. Arrow keys move through the full list and scroll the selected item into view.
The information button opens Keyboard Shortcuts. When the address lives in a visible sidebar,
⌘L and a click on the address open a narrower panel over it, with the current URL selected.
The first character you type replaces the selection. With the sidebar hidden the panel stays centred.

As in Chrome and Arc, an address being typed completes inline to the site visited most that starts with
it (or, once a `/` is typed, the page), counting each page's visits in the history and the open tabs:
Enter goes there, Tab or → at the end takes the completion to keep typing, and deleting turns it off until
the next character. The completion is the first result, with what was typed alone below it.

## History and closed tabs

**Archive → View History** (⌘Y on Mac, Ctrl+Y elsewhere) shows visits grouped by local date. Search by
title, domain or URL. Enter either date or both as `YYYY-MM-DD`. Use Older or Newer to move through 80
visits at a time.
Open a web result in a new tab or remove a single visit. Include hidden shows hidden and internal rows from
an import. Imported local file and internal addresses are read-only.

Each ordinary profile has its own local SQLite journal in `visits.sqlite`. It keeps each visit until you
remove it or clear history. Replacing the current address in place updates that visit. On first use, Bark
preserves the last known time and visit count for each address in the old cache. Those records appear as
Legacy. The old cache cannot supply times of earlier visits. An exact imported visit replaces a matching
legacy record. Private profiles do not open a journal.

The palette uses `history.json` for the latest 1,000 web addresses. Only the trusted overlay receives history
pages. Neither the journal nor the cache goes into browser state for agents. Search terms and visit URLs
are excluded from usage events. The journal stays on this device.

**Clear Browsing Data…** (⇧⌘⌫, the Bark menu or the palette) opens Settings ▸ Privacy, which clears the
active profile's browsing: its history from the last hour, today, the last 7 days or all time; cookies and
every site's storage, and the cache, which Chromium keeps no dates for and so are cleared whole whatever
the range (the extensions' own storage stays); and the downloads list from that range, keeping the files.
With All Time, clearing the history also forgets the closed tabs and each tab's Back and Forward. It asks
once more, naming what goes, before it clears. **Clear Cache** (palette) empties the active profile's HTTP
cache while keeping cookies and site storage; **Clear Cache and Hard Reload** (⌥⇧⌘R, View menu or palette)
does the same and reloads the active page past the cache.

⇧⌘T (Reopen Closed Tab, in the File menu and the palette) brings back the profile's last closed tab, as in
Arc: in its zone and at its place there, with Back and Forward as they were, restored as a sleeping tab
wakes (`navigationHistory.restore`). Each profile remembers its last 25 closed tabs across launches in
`closed-tabs.json` (in memory only for the Private profile). Tabs agents close, tabs moved to another profile
and Today tabs archived for being left unseen are left out; cleared ones are not.
