# The sidebar and relaunching

## The sidebar

As in Arc: Favorites (an icon grid) and Pinned tabs sit above the divider and are saved to `sidebar.json`
in the profile; Today tabs below it are saved there too, open newest first, and go to the Archive when cleared or left unseen. Drag tabs between the three, or
right-click one for its menu. A Favorite or Pinned tab can be given its own name with **Rename Tab…** in
its menu (or by double-clicking a Pinned tab), shown in place of its page's title and saved with it in
`sidebar.json` (`name`); Enter keeps it, Escape the old one, and an empty name goes back to the page's
title, as does moving the tab to Today. Drag the sidebar's edge to resize it (double-click for the default width).

Favorites sit in a grid as Arc lays them out: as many columns, up to four, as keep a tile at least 47
points wide, then as few as need no more rows, so the rows come out even. Five go 3 + 2, seven 4 + 3, and
four in a narrow sidebar 2 × 2. A short last row starts at the left, and the icons are 16 points.

The sidebar keeps Arc's measures: rows 36 points tall and 17 round with 5 between them, Favorites tiles 47
tall and 8 apart, and the address as tall and as round as a row. The sidebar's button sits beside the
window's buttons, and Back, Forward and Reload at the row's end. A static outline marks the active Favorite.
The speaker beside a tab's icon mutes it without moving its title. While a page loads, a thin bar runs
under its address. A space imported from Arc in its indigo dark theme is drawn in the tones measured on
Arc's sidebar.

The list follows the open tab. When another row becomes the open one, by ⌘T, ⌘1 to ⌘9, the next or
previous tab or a click, the list scrolls just far enough to show the whole row, over about 0.22 seconds.
A row already in view never moves the list, nor does the open tab's row moving as its folder opens or
shuts. A tab you open behind the page (⌘-click, a middle click, Open Link in New Tab) is brought into view
the same way, and the tab you were on stays open; one an agent or an extension opens behind is not. While
you scroll the list, and for a moment after, it is left to you. A sidebar hidden and shown again brings in
only a row opened while it was away. While ⌘T's bar is open, the New Tab row is drawn as the open one, and
the tab on screen gets its fill back when the bar closes. A pinned folder that is shut keeps the open tab's
row under its header meanwhile.

Dragging the sidebar's edge sizes it between 164 and 500 points, the edge staying under the pointer. A slow
drag (under 50 points a second) that comes within 14 points of 228, Arc's width, snaps to it with a haptic
tick, and holds there until the drag is 20 points past it; a quick one goes by. Dragged under 82 points the sidebar hides and keeps the width it had when the
drag began, and dragged back out in the same drag it shows again. The first time, a toast says Toggle Sidebar's
keys show and hide it (⌘S unless rebound in Settings ▸ Shortcuts; the View menu, with none). Below 212 points the top row has no room for all of its
buttons: it shows Back and Forward and a "…" (More Navigation) with Reload and Hide Sidebar. The media
player keeps one row of buttons there, and leaves Picture in Picture to the menu (⌥⌘P).

A tab is chosen as the button goes down, not on release, as Arc's is, so its page is on its way while the
finger is still on the row. A live folder's pull requests are too. A press that turns into a drag of the tab
takes the choice back: the page that was showing shows again, so a tab dragged from the background moves, or
opens in Split View at the page's edge, without being switched to. With ⌘ or ⇧ held, a tab or Favorite is
chosen as the button comes up instead, and its click says which keys were held; so is a picked tab, which a
plain click would let go of the picks its drag carries. A row gives a little under
the press (to 0.992), a Favorite's tile a little more (0.99). Dragging a tab or folder in the sidebar ticks
each time the place it would drop at changes.

As in Arc, a dragged tab is lifted onto the pointer on a card, its row or tile left behind faded. The card is
a row while it is over Pinned or Today (held where it was pressed) and morphs into a Favorite's tile, centred
on the pointer and as wide as the grid's tiles will be with it in, as it goes over Favorites, and back into a row as it leaves them. With picks it carries their
count. Held over Favorites from elsewhere, the grid makes room for it: an empty tile opens where it would
land and the others spring aside. Let go, the card waits where it was dropped until the tab has moved (at
most 400 ms), then the tab flies from it into its new place. A tab that
moves any other way (⌘D, Unpin, Add to Favorites, another profile) flies from its old place to its new one,
changing from row to tile on the way. Under Reduce Motion it changes at once.

### Picking several tabs

As in Arc, ⌘-click a Pinned or Today tab to pick it as well as the open one, and ⇧-click to pick every row
from the last one picked to it. ⌘-click a picked tab to let it go. Picked rows are lit, and they go
together: drag one and the others follow, in the sidebar's order, each with its split, into Today, Pinned
or a folder. Right-click one of them for their shared menu: **Copy Links** (one per line), **Open in
Split View** (while none is in a split and all are in Pinned or all in Today, and dimmed past four),
**Duplicate**, **Move to ▸** another profile, **New Folder with N Items** (in the first Pinned pick's
place, or at the top of Pinned) and
**Archive Tabs**, Pinned ones too. Escape or a plain click lets the picks go, as does going to another
profile; a tab that is closed, archived, moved away or put in a split leaves them by itself. Favorites
are not picked: ⌘-click one to open it.

Shortcuts: ⌘S slides the sidebar away, ⌘D pins or unpins the tab, ⇧⌘C copies its URL (⌥⇧⌘C as a
Markdown link) and says so in a toast at the page's foot, ⇧⌘2 copies a screenshot of it, ⌘1 to ⌘8 go to the
tab at that place (⌘9 to the last), counting other profiles’ Favorites while they are [shared](profiles.md),
and ⌃1 to ⌃9 to the profile at that place. As in Arc and Chrome, ⇧⌘R reloads without the cache, ⌘+, ⌘- and ⌘0 zoom, ⌥⌘U views the page’s source and ⌘P prints. ⌘/ (or Help ▸ Keyboard Shortcuts) lists them all, searchable.

As in Arc, ⌥⌘↓ and ⌥⌘↑ go to the next and previous tab, ⇧⌘K clears Today, ⌥⌘V opens what the clipboard holds
in a new tab (a link, or a search for anything else; macOS only for now, as Rune cannot read the clipboard on
Windows and Linux), and ⌥⌘N opens a Little Arc. ⌃⇥ is the **tab switcher**:
a tap goes back to the tab used before, and held, ⌃ shows the five most recent tabs of this session as cards
(a split is one card), newest first. ⌃⇥ again moves on, ⌃⇧⇥ or ⌃` back, both wrapping (⌃` is Bark's only while the switcher is open: otherwise it is the page's, VS Code for the Web's terminal among them); letting go of ⌃
goes to the card picked, Escape stays put (Tabs ▸ Recent Tabs, the palette, or keys without ⌃ go to the
most recent tab at once), and the pointer picks a card by hovering and goes with a click
(`apps/shell/src/recent-tabs.ts`, `apps/ui/src/TabSwitcher.ts`). New Folder has no key, as in Arc.

### The hidden sidebar comes out at the window's edge

As in Arc, on macOS: with the sidebar hidden, rest the pointer at the window's left edge and the sidebar slides out
over the page, a floating panel with rounded corners and a faint shadow. The page keeps its place and
size under it. The pointer has to stay in the 5 pt strip along the edge for 120 ms, so brushing past
shows nothing. Leaving the window through its left edge brings the sidebar out too (on a second screen,
say), but leaving through the top does not. The sidebar springs out, and it stays out while the pointer
is on it or within 76 pt of it. Move further than that and it slides away in about a tenth of a second.
With the pointer out past the window's left edge it stays 1.5 s: Arc keeps it while the pointer is within
~256 pt of the window, which Bark can't hear, so a pointer gone to the app beside Bark doesn't leave it out.
A menu, a rename field, a drag or a surface (Downloads, say) that started in it keeps it out until it
closes; a menu that closes with the pointer still on the sidebar leaves it out, and the pointer's next move
decides. Clicking another app sends it away, and a window that isn't key brings it out at no edge. ⌘S
while it is out keeps it beside the page, docked as usual.

In full screen with the sidebar hidden, the page fills the screen, square, with no inset or rounded
corners, and the edge still brings the sidebar out. A page in its own full screen (a video) takes the
screen whole: the sidebar out goes at once, and the edge brings nothing out over it.

How it works: the decisions are in `packages/protocol/src/floating-sidebar.ts`, a pure state machine
with no clock of its own, tested in `floating-sidebar.test.ts`. The UI hears the pointer through Rune's
hover: the app (`.edge-window`), the strip at the edge, the floating sidebar and the slack beside it
(`EdgeZones` in `App.ts`). It waits with `WaitAtHiddenEdge` and asks the shell to show or hide the
sidebar. The shell (`apps/shell/src/floating-sidebar.ts`) drives the slide on the display's clock and
tells the window where the sidebar is. Because the CEF and WebKit pages are native views above Rune,
`Window.swift` cuts a rounded hole in every page where the sidebar is (`FloatingCover`), and lets
presses there through to Rune (`bark_floating_check`, run by `cargo test`, checks where a press goes). It
also draws the shadow. Cutting through the page with a mask and
letting presses pass is the idea from bark#34 by xHeaven. The Windows and Linux hosts don't cut the
pages yet, so there the hidden sidebar stays hidden (`floatsSidebar`).

## Keyboard shortcuts and websites

A website's own shortcuts come first, as in Chrome and Arc: ⌘F in Google Docs is the document's find,
⌘P in VS Code for the Web its quick open, ⌥⌘V in Sheets its paste. Bark runs a shortcut only when the page
leaves the key alone, except the keys that manage Bark itself, which never reach the page: ⌘Q, ⌘H and ⌘M,
the numbered ⌘1 to ⌘9 and ⌃1 to ⌃9, and by default the shortcuts for tabs, windows and profiles (⌘T, ⌘L,
⌘W, ⇧⌘T, ⌘S, ⌃⇥, ⌥⌘↓ and their kind; `PREFER_BARK_BY_DEFAULT` in `packages/protocol/src/shortcuts.ts`).
Each shortcut's priority can be changed in [Settings ▸ Shortcuts](settings.md#shortcuts): **Prefer Bark**,
**Prefer Websites**, or **Use Both**, which gives the page the first press and, when the page keeps it,
says "Press ⌘W again to Close Tab" and takes the next press for Bark (`apps/shell/src/use-both.ts`); in a Little
Arc, where the toast has nowhere to show, a press the page kept stays the page's. How
each engine hands keys back is in [Engines](engines.md#keyboard-shortcuts). An extension's own `commands`
shortcuts would come before the page too, but Bark does not run extension commands yet
([Extensions](extensions.md)).

## Pinned tabs and their pages

As in Arc, a Favorite or Pinned tab remembers the page it was pinned to: its address, and the title and
icon it had there (`pin` in `sidebar.json`). A tab is pinned to the page it is on when it comes into
Favorites or Pinned; moved to Today, it lets the pin go. A tab saved before Bark kept pins is pinned to
the page it was saved on, and one imported from Arc to Arc's own pinned page (its `savedURL`). A pin that
redirects (a sign-in page, `example.com` to `www.example.com`) counts the page it lands on as home, but
takes its title and icon only from its own site (`www.` or not), so a sign-in page elsewhere does not
rename it; a pin that moves to another of its maker's hosts (`gmail.com` to `mail.google.com`) keeps the
name it was pinned with. A fragment (`#inbox`) is a place on the pinned page, not another page, and so is
the first route the app puts on its address within three seconds of loading it (`replaceState` or
`pushState` from `/` to `/home`); a move after that one is the person's, and is away. ⇧⌘T brings back a
removed Pinned tab still pinned to its page.

- **Away from its page.** Once a Pinned tab leaves its pinned page, its row shows the page's icon, a
  slash (4 × 15 pt, 30 % ink) and the title of the page it is on. The icon and slash are the way back:
  under the pointer they show the pinned page's icon and the row says "Back to Pinned URL" under its
  title. A click there goes back, as a new page, so Back returns to where it was. **Replace Pinned URL
  with Current** in its menu makes the page it is on its pinned page.
- **Close and Keep Pinned.** On the open Pinned tab, and on one away from its page, the close button is a
  **−** ("Close and Keep Pinned", with ⌘W on the open one). It unloads the tab and takes it back to its
  pinned page, title and icon too, with no Back. Closed while open, the tab used before it shows (a
  Favorite or Pinned tab that was closed is passed over), not the one next to it; with none left, no tab
  shows. ⌘W, Close Tab in its menu and a middle click do the same, and so does ⌘W on a Favorite. Only
  tabs that were on screen count as used: one opened in the background and never shown is passed over.
- **Archive.** On any other Pinned tab (in the background on its pinned page, loaded or not) the button is
  an **✕** ("Archive This Tab"): the tab goes to the [Archive](archive.md), out of Pinned.
- **Unpinning** stays its own act, as in Arc: **Unpin Tab** in its menu, ⌘D, or dragging it out of Pinned.
- **Sync.** [Bark Sync](sync.md) shares a Pinned tab as its pinned page, not the page it is on.

## Collapsing Pinned

As a click on a space's name does in Arc, a click on the profile's name above Pinned collapses its Pinned
tabs and folders under it, and another shows them again; a chevron before the name says which, in the
place of the profile's icon, as Arc's space name has it. The choice is kept per profile in `profiles.json`. Collapsed, only the open Pinned
tab stays listed under the name (with the other half of its split, if it is in one). Rename the profile or
change its icon with a double-click on its name, F2 or ⌘Return on it, or **Edit Name and Icon…** in its
menu; the name's tooltip says so. A click waits out a double-click (half a second, the interval the
native host pairs clicks within) before it folds anything, and clicks right after a double-click, or after
a second click the host did not pair, are let go until half a second passes with none, so renaming never
folds Pinned on the way. Return on the focused name folds it at once, and so does Space in the web host;
the native host presses the name on Space as a click does, so there it folds after the same half-second. A
profile with nothing pinned has nothing to fold (Return on its name renames it), and the Private profile's
name does not fold. A new folder opens collapsed Pinned, as it is named where it shows.

A collapsed name still takes a Today tab: held over it, or over the open tab under it, the name becomes a
36 pt band across the sidebar, and let go there the tab is pinned last, with the section left collapsed.

## Across launches

Quitting, relaunching or updating brings the window back as it was: every tab, Favorite, Pinned and
Today, in its place, with its groups, splits and folders, and the tab on screen shown again. Each tab
comes back asleep and wakes where it was, with up to 50 pages of Back and Forward either side (their
addresses and titles, not form or scroll state). The tabs ⇧⌘T can bring back are kept too, in
`closed-tabs.json`. The Private profile does not come back: nothing of it was kept (see [Profiles](profiles.md)).
