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

Each profile keeps its browsing history in `history.json`: every web page (`http:` and `https:`) it
visited, once each, with its title, icon and last visit, newest first, up to a thousand. A page that
rewrites its address in place (`history.replaceState`, as a map or a video's time does) stays one entry. Typing in the palette
finds them under History, below the open tabs, leaving out pages a tab is already on. The history is not
part of `BrowserState`, which agents read too: the shell sends it on a channel of its own
(`Channel.history`) to the palette's view alone, while the palette is open and only when it changed. It is
written at most every two seconds, and at once when the browser quits. Inline (`data:`) icons are not
kept.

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
