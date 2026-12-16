# Importing

## Importing from Arc

File → Import from Arc… (or the palette) opens a sheet over the page, in the same overlay view. It reads
Arc's sidebar (`StorableSidebar.json`) and its Chromium profile (`User Data/Default`) without changing
anything in Arc. On a Mac they are in `~/Library/Application Support/Arc`. Arc for Windows is a packaged
app, so there they are in its package's folder, `%LOCALAPPDATA%\Packages\TheBrowserCompany.Arc_…\LocalCache\Local\Arc`,
or in `%LOCALAPPDATA%\Arc` for some installs (`arcDirectoriesOf` in `apps/shell/src/places.ts`); its file
can hold an empty container before the one with the library, which the reading passes over. Then it brings
over what is ticked, in this order:

- Cookies first, so the tabs open signed in, on a Mac. Arc encrypts them as Chrome does on macOS; the key
  comes from the "Arc Safe Storage" Keychain item, which macOS asks before giving out. Partitioned cookies
  are skipped. On Windows Arc's sign-ins are not offered: their key is not Bark's to read.
- Extensions Arc installed from the Chrome Web Store, installed again from there into Bark's Chromium
  ([Extensions](extensions.md)). They run on Chromium pages, not on WebKit ones. A host without Chromium
  (`Extensions` in `HostFeature`) lists none and leaves Arc's extensions where they are.
- Each chosen space gets the Favorites of its Arc profile and its own pinned tabs. Two spaces sharing
  an Arc profile get separate copies of the same Favorites. A space with only Favorites can come over
  too. Picking Favorites alone, or reading an older file without space profiles, puts the Favorites in
  the profile on screen. Favorites take precedence over pinned tabs with the same URL.
- A space matching an existing profile's name joins it. The first unmatched space uses the profile on
  screen if it is still free. Each remaining space creates a profile with its Arc name, emoji or triangle
  symbol and theme. Tabs keep their folders (nested ones too), collapsed
  by default as in Arc, after what is already pinned; URLs a profile already has are skipped, and a folder
  none of whose tabs came over is not made. Arc's live folders are left out.

Only Favorites follow Arc profile assignments. Sign-ins and extensions still come from Arc's Default
profile. If selected, they go to the destinations of spaces with pinned tabs, or to the current
profile when importing without pinned tabs. A newly created Favorites-only profile receives neither.
Leave those options off when you want to keep a custom Arc profile's sign-ins separate.

The import keeps running if the sheet is closed; opening it again shows its progress.

## Refresh Arc site searches

From the repository root, preview the active shortcuts from every Arc profile on this Mac.
Pass `--apply` to save them in Bark and restart Bark to reload the list.

```sh
bun run import:arc-searches
bun run import:arc-searches --include-discovered --alias y=youtube.com --alias t=youtube.com --alias yt=youtube.com --apply
```

The example adds three YouTube shortcuts. Type `y`, `t`, or `yt` in the command bar and press
Tab or Space. Tab also accepts a unique prefix of an active domain. Space requires an exact
keyword so ordinary phrases stay intact. If `y` already works with Tab, add `--alias y=youtube.com`
to enable Space for the same search. Add `--alias н=youtube.com` to use the same physical key
on a Ukrainian keyboard.

Discovered engines are opt-in and require a complete keyword followed by Tab.
The importer skips disabled engines, unsupported internal URLs and POST templates.
It handles Arc's history and bookmark keywords locally.

The script merges into one browser-wide list. Existing Bark entries win. Among Arc entries,
active shortcuts take precedence over discovered ones, then the most used shortcut wins.
The script backs up a changed file before replacing it. An unchanged import writes nothing.
Use `--profile "Profile 5"` to restrict the source, or repeat the option. Use `--arc-data` for
a Chromium User Data directory and `--bark-data` for a different Bark data directory.

Rune keeps the command bar focused when the keyword becomes a badge. Backspace in the empty
field clears it. The badge and selection use the destination's color, an optional lowercase
`#rrggbb` `color` in `site-searches.json`, or a matching tab's icon tint. Custom profiles,
including runs with a temporary `BARK_PROFILE_DIR`, read their own file. Only the standard
installed macOS profile seeds a missing file from Arc's Default profile on launch.

## Importing from Chrome

Most people come from Chrome, so File → Import Bookmarks and History… (or the palette, Settings ▸
General, or the plus menu) opens a sheet like Arc's for Chrome and the browsers built like it: Chrome, Edge,
Brave, Vivaldi and Chromium, and Arc's own Chromium profile for its history. The shell looks where each
keeps its profiles on macOS, Windows and Linux (`chromiumHomesOf` in `apps/shell/src/places.ts`, the
Flatpak and Snap folders on Linux too), lists each profile `Local State` names that has bookmarks or a
history, and the user picks one, with its bookmarks, its history or both. Nothing in the browser changes.

- **Bookmarks** become Pinned tabs, asleep as Arc's do, in one folder named after the browser ("Imported
  from Chrome"), collapsed, at the end of Pinned: what is on the bookmarks bar at its top, as the bar shows
  them, and Other Bookmarks and Mobile Bookmarks as folders in it, with the bookmarks' own folders inside
  (`placeBookmarks` in `apps/shell/src/chromium.ts`). Favorites are left as they are. Each address comes
  once, an address the profile has a tab on already is skipped, and a bookmarklet or a `chrome:` page is
  left out. Their icons come from the browser's `Favicons`. They are read from both of the profile's
  bookmark files (`BOOKMARK_FILES`): `Bookmarks`, and `AccountBookmarks`, where Chrome keeps the bookmarks
  of a profile signed in to a Google account while `Bookmarks` stays empty. A bookmark file that is there
  but cannot be read is not counted as none: the sheet shows the Bookmarks card greyed out with why.
- **History** brings individual visits from the selected Chromium profile into the active Bark profile.
  Pick Arc here for its history. Bark matches the source browser, profile directory, visit ID, address
  and microsecond timestamp. Two visits to one page stay separate. A URL without any surviving visit rows
  contributes its last known time. View History (⌘Y on Mac) searches the whole local journal, including
  older pages outside the command palette. Hidden and internal entries require Include hidden.
  Only web links can be opened from this list.

Importing again adds only what is new: bookmarks go in the folders an earlier import made, and the history
merges to the same thing. Chrome keeps `History` and `Favicons` as SQLite databases it locks while it runs,
so each is copied to a temporary folder and read there with `node:sqlite`, then the copy goes. Passwords,
cookies and extensions are not brought over.

## Keyboard shortcuts on macOS

Choose **File → Import Keyboard Shortcuts from Arc…**. Bark reads Arc’s saved changes and the
macOS App Shortcuts for Arc. Review the number of changes and the unavailable actions before
choosing Import. A macOS assignment takes priority. Bark keeps compatible Arc aliases and shows
them in **Help → Keyboard Shortcuts**. Import applies to all profiles. Bark backs up an existing
`shortcuts.json` before replacing it and updates open windows immediately.

Press Control-Tab to return to the last selected tab. Hold Control to see up to five recent tabs
across profiles, then press Tab to advance or Shift-Tab to go back. Release Control to select,
click a preview to choose it, or press Escape to cancel. Private tabs stay separate. Other Next Tab
and Previous Tab shortcuts follow the sidebar order.
