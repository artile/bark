/**
 * The sidebar's tab rows (`App.ts`): the Favorites' tiles, the Today and Pinned tabs' rows, a split's one
 * row, and Today's groups. Each row is a drag source and a drop target, and says where a drop on it lands.
 * Rows are kept between renders while nothing they draw from changed (`row-cache.ts`).
 */
import { tinted, AgentOrb } from "../presentation.ts"
import {
	FolderId,
	GroupId,
	type PinnedPage,
	type Split,
	SplitId,
	splitOf,
	type Tab,
	TAB_NAME_MAX,
	type TabGroup,
	TabId,
} from "@bark/protocol"
import { Match } from "effect"
import { Favicon, Icon } from "../Icon.ts"
import { Dragged, DropSlot, slotOnPinnedTab } from "../pinned.ts"
import { makeRowCache } from "../row-cache.ts"
import { TAB_DRAG } from "../SplitDrop.ts"
import { titleOf } from "../tabs.ts"
import { iconTone } from "../theme.ts"
import { AppMessage, FOLDER_DRAG, type H, SHARED_DRAG, TabNameInput } from "./def.ts"
import { NativeClass, DRAG_HANDLE, nativeAttributes } from "../native-contract.ts"
import { ariaFlag } from "../aria.ts"

/** What a drop of the sidebar's own drag on `slot` says: the tab or folder it carries, landing there. */
export const droppedOn = (data: Readonly<Record<string, string>>, slot: DropSlot) => {
	const tab =
		data[TAB_DRAG] ?? (slot._tag === "Zone" && slot.zone === "Favorite" ? data[SHARED_DRAG] : undefined)
	const folder = data[FOLDER_DRAG]
	if (tab !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Tab.make({ id: TabId.make(tab) }), slot })
	if (folder !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Folder.make({ id: FolderId.make(folder) }), slot })
	return undefined
}

/**
 * A click on a tab's button: a plain one selects it, ⌘ picks it or lets it go, and ⇧ picks the rows up to it
 * (`picks.ts`).
 */
const clickedTab =
	(id: TabId) =>
	({ meta, shift }: { readonly meta: boolean; readonly shift: boolean }) =>
		meta
			? AppMessage.CommandClickedTab({ id })
			: shift
				? AppMessage.ShiftClickedTab({ id })
				: AppMessage.ClickedTab({ id })

/** Enter and Escape in a name being typed, unless they are an input method's, which is composing. */
export const nameKey =
	(pressedEnter: AppMessage, pressedEscape: AppMessage) =>
	({ key, composing }: { readonly key: string; readonly composing: boolean }) =>
		composing ? undefined : key === "Enter" ? pressedEnter : key === "Escape" ? pressedEscape : undefined

/**
 * The field a Favorite's or Pinned tab's name is typed into while it is renamed: Enter keeps what was
 * typed, Escape the name it had, and an empty name gives it back its page's title.
 */
export const TabNameField = (h: H, tab: Tab, typed: string | null) =>
	h.input
		.ref(TabNameInput)
		.class("tab-name-input")
		.attrs({
			type: "text",
			"aria-label": "Tab Name",
			placeholder: tab.title === "" ? "Tab Name" : tab.title,
			spellcheck: "false",
			autocomplete: "off",
			maxlength: String(TAB_NAME_MAX),
		})
		.value(typed ?? titleOf(tab))
		.on("input", ({ value }) => AppMessage.TypedTabName({ value }))
		.on("keydown", nameKey(AppMessage.PressedEnterInTabName(), AppMessage.PressedEscapeInTabName()))
		.on("blur", AppMessage.BlurredTabName())

/**
 * The drag source and drop target every tab is: `slotAt` says where a drop on it lands, from where the
 * pointer is in its box. A Pinned tab also takes folders. Named, it glides from its old place to its new
 * one when the arrangement changes. The optional tint supplies a Favorite’s focus ring.
 */
const DraggableTab = <B extends ReturnType<H["li"]["class"]>>(
	builder: B,
	tab: Tab,
	slotAt: (box: Box) => DropSlot,
	tint?: Tab["tint"],
) => {
	const row = TabDragSource(builder, tab)
		.dropTarget({
			accepts:
				tab.zone === "Pinned"
					? [TAB_DRAG, FOLDER_DRAG]
					: tab.zone === "Favorite"
						? [TAB_DRAG, SHARED_DRAG]
						: [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attr("data-tab", tab.id)
	return tint ? tinted(row, [tint]) : row
}

/**
 * What a tab is to the pointer: dragged around the sidebar (or onto the page's edges, into Split View),
 * closed with the middle button, and its menu on a right click.
 */
const TabDragSource = <B extends ReturnType<H["li"]["class"]>>(builder: B, tab: Tab) =>
	builder
		.draggable({ [TAB_DRAG]: tab.id }, { effectAllowed: "move" })
		.on("dragstart", AppMessage.StartedDraggingTab({ id: tab.id }))
		.on("dragend", AppMessage.EndedDragging())
		.on("mouseup", ({ button }) =>
			button === 1 ? AppMessage.MiddleClickedTab({ id: tab.id }) : undefined,
		)
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedTab({ id: tab.id, x, y }), {
			preventDefault: true,
		})

export interface Box {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/** Where a drop on a row of `span` tabs from `index` lands: before them, or after them. */
const slotIndex = (box: Box, index: number, axis: "x" | "y", span = 1) =>
	(axis === "x" ? box.x < box.width / 2 : box.y < box.height / 2) ? index : index + span

/** How far down its box the pointer is, from 0 at the top to 1 at the bottom. */
export const fractionOf = (box: Box) => (box.height <= 0 ? 0.5 : box.y / box.height)

/**
 * A zone's own box takes drops past its last tab or row, and into it when it is empty. Pinned's takes
 * folders too.
 */
export const DropZone = <B extends ReturnType<H["div"]["class"]>>(builder: B, slot: DropSlot) =>
	builder
		.dropTarget({
			accepts:
				slot._tag !== "Zone"
					? [TAB_DRAG, FOLDER_DRAG]
					: slot.zone === "Favorite"
						? [TAB_DRAG, SHARED_DRAG]
						: [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", () => AppMessage.DraggedOver({ slot }))
		.on("drop", ({ data }) => droppedOn(data, slot))

const dropClass = (
	slot: DropSlot | null,
	zone: "Favorite" | "Today",
	index: number,
	last: boolean,
	span = 1,
) =>
	slot?._tag !== "Zone" || slot.zone !== zone
		? false
		: slot.index === index
			? "drop-before"
			: last && slot.index === index + span && "drop-after"

/** The line before or after a Pinned row, or the ring on a tab a drop would fold into a folder with. */
export const pinnedDropClass = (
	slot: DropSlot | null,
	folder: FolderId | null,
	index: number,
	last: boolean,
	id: string,
	span = 1,
): string | false =>
	slot === null
		? false
		: Match.valueTags(slot, {
				Pinned: (at): string | false =>
					at.folder !== folder
						? false
						: at.index === index
							? "drop-before"
							: last && at.index === index + span
								? "drop-after"
								: false,
				Onto: ({ tab }): string | false => (tab === id ? "drop-onto" : false),
				Into: (): false => false,
				Zone: (): false => false,
			})

/**
 * What a profile's pane draws its tabs with: its own active tab, and in the active pane the drop line
 * and which tabs glide when the arrangement changes.
 */
export interface Pane {
	readonly activeTabId: TabId | null
	/**
	 * The tab on screen. While ⌘T's bar takes `activeTabId` (and its fill), the tab is still the page
	 * shown, so it is still the current one to assistive technology, and a shut folder still shows it.
	 */
	readonly shownTabId: TabId | null
	readonly dropSlot: DropSlot | null
	/** What is being dragged in the active pane. */
	readonly dragging: Dragged | null
	/** The folder whose name is being edited, in the active pane, and the name typed so far. */
	readonly renaming: FolderId | null
	readonly folderName: string | null
	/** The tab whose name is being edited, in the active pane, and the name typed so far. */
	readonly renamingTab: TabId | null
	readonly tabName: string | null
	/** The Pinned tab whose way back to its pinned page the pointer is on, in the active pane. */
	readonly pinHover: TabId | null
	/** The tabs agents are acting on, which are marked. */
	readonly driving: ReadonlyArray<TabId>
	/** Every split, each drawn as one row where its first tab is. */
	readonly splits: ReadonlyArray<Split>
	/** The tabs picked with ⌘/⇧-click, in the active pane, drawn lit as the open one is. */
	readonly picks: ReadonlyArray<TabId>
	/** The tabs a drag carries, in the active pane: each row stays behind, faded, as `DragGhost` follows the pointer. */
	readonly lifted: ReadonlyArray<TabId>
	/** Drawn folded away in a shut folder, whose open tab its header shows instead. */
	readonly folded?: boolean
	/** Whether the tab being dragged folds onto a Pinned tab it is held over (`slotOnPinnedTab`). */
	readonly folds: boolean
	/** The folder whose header the pointer is on, which is measured for its preview. */
	readonly hoveredFolder: FolderId | null
	/** The last tab a link opened behind the page, whose row the list brings into view. */
	readonly openedBehind: TabId | null
}

/**
 * What a row draws from beyond its tab, in the order its cache compares them: whether it is the active
 * tab (drawn open, and the page on screen), opened behind, marked as driven, and the drop line on it. Not `h`, which is new every
 * render: a row is elements alone, whose builders do not keep it, so one drawn with an earlier `h` is
 * still good.
 */
const rowDeps = (tab: Tab, pane: Pane, drop: string | false, index: number) => [
	index,
	tab.id === pane.activeTabId,
	pane.picks.includes(tab.id),
	pane.lifted.includes(tab.id),
	tab.id === pane.shownTabId,
	tab.id === pane.openedBehind,
	tab.id === pane.renamingTab && `edit:${pane.tabName ?? ""}`,
	tab.id === pane.pinHover,
	drivenOf(pane, tab),
	drop,
]

const keptFavorites = makeRowCache<Row>()

const keptToday = makeRowCache<Row>()

const keptPinned = makeRowCache<Row>()

/** A Favorite or Pinned bookmark's icon, kept across navigations while the page loads or moves away. */
const pinnedFavicon = (tab: Tab) =>
	tab.pin !== null && tab.pin.favicon !== null ? { ...tab, favicon: tab.pin.favicon } : tab

export const FavoriteTile = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Favorite", index, index === count - 1)
	return keptFavorites(tab.id, tab, rowDeps(tab, pane, drop, index), () =>
		FavoriteTileOf(h, tab, index, pane, drop),
	)
}

/**
 * Another profile's Favorite, which can only move within Favorites: `local` is the page this profile opened it
 * in, if it has. Its source tab stays in its own profile, whose tile alone is `matched`: drawn beside it, this
 * one would take the flight of a tab made a Favorite there.
 */
export const SharedFavoriteTile = (
	h: H,
	tab: Tab,
	index: number,
	count: number,
	pane: Pane,
	owner: string,
	local: Tab | undefined,
) => {
	const tone = iconTone(tab.tint)
	const label = `${titleOf(tab)} — Shared from ${owner}`
	const slot = (box: Box) =>
		DropSlot.cases.Zone.make({ zone: "Favorite", index: slotIndex(box, index, "x") })
	const tile = h.li
		.key(tab.id)
		.class(
			"favorite",
			local !== undefined && local.id === pane.activeTabId && "active",
			pane.lifted.includes(tab.id) && "lifted",
			local !== undefined && drivenOf(pane, local) && "driven",
			local?.loading === true && "loading",
			tab.tint !== null && "tinted",
			tone === "Light" && "icon-light",
			tone === "Dark" && "icon-dark",
			dropClass(pane.dropSlot, "Favorite", index, index === count - 1),
		)
		.draggable({ [SHARED_DRAG]: tab.id }, { effectAllowed: "move" })
		.on("dragstart", AppMessage.StartedDraggingSharedFavorite({ id: tab.id }))
		.on("dragend", AppMessage.EndedDragging())
		.on("mouseup", ({ button }) =>
			button === 1 && local !== undefined ? AppMessage.MiddleClickedTab({ id: local.id }) : undefined,
		)
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedTab({ id: tab.id, x, y }), {
			preventDefault: true,
		})
		.dropTarget({ accepts: [TAB_DRAG, SHARED_DRAG], dropEffect: "move" })
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slot(box) }))
		.on("drop", (box) => droppedOn(box.data, slot(box)))
		.attr("data-tab", local?.id ?? tab.id)
	return (tab.tint ? tinted(tile, [tab.tint]) : tile).children(
		h.button
			.class(NativeClass.favoriteSelect)
			.attrs(DRAG_HANDLE)
			.attrs({
				title: label,
				"aria-label": label,
				"aria-current": local !== undefined && local.id === pane.shownTabId ? "page" : undefined,
			})
			.on("click", AppMessage.ClickedSharedFavorite({ id: tab.id }))
			.children(Favicon(h, pinnedFavicon(tab))),
	)
}

const FavoriteTileOf = (h: H, tab: Tab, index: number, pane: Pane, drop: string | false) => {
	const tone = iconTone(tab.tint)
	return DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"favorite",
				tab.id === pane.activeTabId && "active",
				pane.lifted.includes(tab.id) && "lifted",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				tab.tint !== null && "tinted",
				tone === "Light" && "icon-light",
				tone === "Dark" && "icon-dark",
				drop,
			),
		tab,
		(box) => DropSlot.cases.Zone.make({ zone: "Favorite", index: slotIndex(box, index, "x") }),
		tab.tint,
	).children(
		h.button
			.class(NativeClass.favoriteSelect)
			.attrs(DRAG_HANDLE)
			.attrs(nativeAttributes({ matched: tab.id }))
			.attrs({
				title: titleOf(tab),
				"aria-label": titleOf(tab),
				"aria-current": tab.id === pane.shownTabId ? "page" : undefined,
			})
			.attr("data-select-tab", tab.id)
			.on("click", clickedTab(tab.id))
			.children(Favicon(h, pinnedFavicon(tab))),
	)
}

/** The mark on a tab an agent is acting on, which says so to the pointer and to a screen reader. */
const AgentMark = (h: H) =>
	h.span
		.class("tab-agent")
		.attrs({
			role: "img",
			title: "An agent is acting on this tab",
			"aria-label": "An agent is acting on this tab",
		})
		.children(AgentOrb(h))

/** Whether an agent is acting on the tab, which the sidebar marks so the user can see it. */
const drivenOf = (pane: Pane, tab: Tab) => pane.driving.includes(tab.id)

/** A Today tab's row: dropping on its top half lands before it. */
const TabRow = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Today", index, index === count - 1)
	return keptToday(tab.id, tab, rowDeps(tab, pane, drop, index), () =>
		TabRowOf(h, tab, pane, drop, (box) =>
			DropSlot.cases.Zone.make({ zone: "Today", index: slotIndex(box, index, "y") }),
		),
	)
}

/**
 * A Pinned tab's row, the child at `index` of `folder`: its top and bottom quarters drop before and after
 * it, its middle onto it, which folds the two tabs into a folder.
 */
export const PinnedTabRow = (
	h: H,
	tab: Tab,
	folder: FolderId | null,
	index: number,
	count: number,
	pane: Pane,
	onto?: DropSlot,
) => {
	const drop =
		onto === undefined && pinnedDropClass(pane.dropSlot, folder, index, index === count - 1, tab.id)
	const folds = pane.folds
	const deps = [
		...rowDeps(tab, pane, drop, index),
		folder,
		pane.dragging,
		folds,
		onto && JSON.stringify(onto),
	]
	return keptPinned(tab.id, tab, deps, () =>
		TabRowOf(
			h,
			tab,
			pane,
			drop,
			(box) => onto ?? slotOnPinnedTab(tab, folder, index, fractionOf(box), pane.dragging, folds),
		),
	)
}

const TabRowOf = (h: H, tab: Tab, pane: Pane, drop: string | false, slotAt: (box: Box) => DropSlot) =>
	DraggableTab(
		h.li
			.key(tab.id)
			.class(
				NativeClass.tab,
				tab.id === pane.activeTabId && "active",
				pane.picks.includes(tab.id) && "picked",
				pane.lifted.includes(tab.id) && "lifted",
				tab.id === pane.openedBehind && "behind",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				drop,
			),
		tab,
		slotAt,
	)
		.attr("data-picked", pane.picks.includes(tab.id) ? "true" : undefined)
		// A shut folder's rows leave their flights to its copy of the open one (`CollapsedActiveTab`).
		.attrs(nativeAttributes({ matched: pane.folded === true ? undefined : tab.id }))
		.children(
			...(pane.renamingTab === tab.id
				? [
						h.span
							.class("tab-rename")
							// The row stays the current one while its name is edited, as its button says otherwise.
							.attr("aria-current", tab.id === pane.shownTabId ? "page" : undefined)
							.children(
								Favicon(h, tab.away ? tab : pinnedFavicon(tab)),
								TabNameField(h, tab, pane.tabName),
							),
					]
				: TabRowContent(h, tab, pane)),
		)

/**
 * What a tab row's close button does, as Arc's (RE § "Closing and pinned tabs, recorded"): a Pinned tab
 * that is open, or away from its pinned page, is closed and kept, back on that page (a −); any other
 * Pinned tab goes to the Archive (an ✕); a Today tab closes.
 */
const closeOf = (tab: Tab, active: boolean): "Keep" | "Archive" | "Close" =>
	tab.zone !== "Pinned" ? "Close" : active || tab.away ? "Keep" : "Archive"

/**
 * A tab row's button, with its icon and title, its speaker, and its close button. A Pinned tab away from
 * its pinned page shows its icon, a slash and the page it is on, and its icon goes back (`PinHome`).
 */
const TabRowContent = (h: H, tab: Tab, pane: Pane) => {
	// The tab on screen, even under ⌘T's bar, which takes its fill but not its page.
	const active = tab.id === pane.shownTabId
	const pin = tab.zone === "Pinned" && tab.away ? tab.pin : null
	const homing = pin !== null && pane.pinHover === tab.id
	const close = closeOf(tab, active)
	const title = titleOf(tab)
	return [
		pin !== null && PinHome(h, tab, pin, homing),
		h.button
			.class(
				NativeClass.tabSelect,
				pin !== null && "away",
				pin === null && (tab.audible || tab.muted) && "with-sound",
				pane.picks.includes(tab.id) && NativeClass.inPicks,
			)
			.attrs(DRAG_HANDLE)
			.attrs({ title: tab.url, "aria-current": tab.id === pane.shownTabId ? "page" : undefined })
			.attr("data-select-tab", tab.id)
			.on("click", clickedTab(tab.id))
			.on("dblclick", () =>
				tab.zone === "Pinned" ? AppMessage.DoubleClickedTab({ id: tab.id }) : undefined,
			)
			.children(
				pin === null && Favicon(h, pinnedFavicon(tab)),
				homing
					? h.span
							.class("tab-text")
							.children(
								h.span.class(NativeClass.tabTitle).children(title),
								h.span.class("tab-subtitle").children("Back to Pinned URL"),
							)
					: h.span.class(NativeClass.tabTitle).children(title),
				drivenOf(pane, tab) && AgentMark(h),
			),
		TabSound(h, tab),
		// While the pointer is on the way back, the row's close button steps aside, as Arc's does.
		!homing &&
			h.button
				.class("tab-close", close === "Keep" && "keeps")
				.attrs(
					Match.value(close).pipe(
						Match.when("Keep", () => ({
							"aria-label": `Close ${title} and Keep It Pinned`,
							title: active ? "Close and Keep Pinned ⌘W" : "Close and Keep Pinned",
						})),
						Match.when("Archive", () => ({
							"aria-label": `Archive ${title}`,
							title: "Archive This Tab",
						})),
						Match.when("Close", () => ({ "aria-label": `Close ${title}`, title: "Close Tab" })),
						Match.exhaustive,
					),
				)
				.on(
					"click",
					close === "Archive"
						? AppMessage.ClickedRemoveTab({ id: tab.id })
						: AppMessage.ClickedCloseTab({ id: tab.id }),
				)
				.children(
					h.span
						.class("close-morph")
						.attr("aria-hidden", "true")
						.children(h.span.class("close-bar"), h.span.class("close-bar")),
				),
	]
}

/**
 * The way back on the row of a Pinned tab away from its pinned page: the page's icon and a slash. Under
 * the pointer it shows the pinned page's icon instead, and a click takes the tab back there.
 */
const PinHome = (h: H, tab: Tab, pin: PinnedPage, hovered: boolean) =>
	h.button
		.class("tab-home", hovered && "hovered")
		.attrs({
			"aria-label": `Back to Pinned URL: ${pin.title === "" ? pin.url : pin.title}`,
			title: pin.url,
		})
		.on("click", AppMessage.ClickedPinHome({ id: tab.id }))
		.on("pointerenter", AppMessage.EnteredPinHome({ id: tab.id }))
		.on("pointerleave", AppMessage.LeftPinHome({ id: tab.id }))
		.children(Favicon(h, hovered ? pin : tab), Icon(h, "slash"))

/** The speaker on a row whose page is making sound, or is muted: a click mutes it, or lets it be heard. */
const TabSound = (h: H, tab: Tab) =>
	(tab.audible || tab.muted) &&
	h.button
		.class("tab-sound", tab.muted && "muted")
		.attrs({
			"aria-label": tab.muted ? `Unmute ${titleOf(tab)}` : `Mute ${titleOf(tab)}`,
			title: tab.muted ? "Unmute Tab" : "Mute Tab",
		})
		.on("click", AppMessage.ClickedTabSound({ id: tab.id }))
		.children(Icon(h, tab.muted ? "muted" : "sound"))

/**
 * One tab of a split's row, as Arc draws a split: its icon and title, side by side with the split's
 * others, the focused one lifted. Each is its own drag source: dropped in the sidebar it takes the split
 * along, and dropped on Favorites or on the page's edge it leaves the split.
 */
const SplitPart = (h: H, tab: Tab, pane: Pane) =>
	TabDragSource(
		h.li
			.key(tab.id)
			.class(
				NativeClass.splitPart,
				tab.id === pane.activeTabId && NativeClass.focused,
				pane.lifted.includes(tab.id) && "lifted",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
			),
		tab,
	).children(
		h.button
			.class(NativeClass.tabSelect, pane.picks.includes(tab.id) && NativeClass.inPicks)
			.attrs(DRAG_HANDLE)
			.attrs({
				title: tab.url,
				"aria-label": titleOf(tab),
				"aria-current": tab.id === pane.shownTabId ? "page" : undefined,
			})
			.attr("data-select-tab", tab.id)
			.on("click", clickedTab(tab.id))
			.children(
				Favicon(h, tab),
				h.span.class(NativeClass.tabTitle).children(titleOf(tab)),
				drivenOf(pane, tab) && AgentMark(h),
			),
		h.button
			.class("tab-close")
			.attr("aria-label", `Close ${titleOf(tab)}`)
			.on("click", AppMessage.ClickedCloseTab({ id: tab.id }))
			.children(Icon(h, "close")),
	)

/**
 * A split's tabs as one row, in Today or Pinned, which takes drops before or after the whole split:
 * `slotAt` says where, and `drop` is the line that shows it.
 */
export const SplitRow = (
	h: H,
	first: Tab,
	members: ReadonlyArray<Tab>,
	pane: Pane,
	drop: string | false,
	slotAt: (box: Box) => DropSlot,
) =>
	h.li
		.key(`split-${first.id}`)
		.class(
			NativeClass.tab,
			"split-row",
			members.some((tab) => tab.id === pane.activeTabId) && "active",
			drop,
		)
		.dropTarget({
			accepts: first.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attrs({ "data-tab": first.id, "aria-label": "Split View" })
		.children(h.ul.class("split-parts").children(members.map((tab) => SplitPart(h, tab, pane))))

/** What a dragged tab looks like under the pointer: a row over Pinned and Today, a tile over Favorites. */
export type CarriedAs = "Row" | "Tile"

/**
 * The shape the tab carried in a drag takes where it would land: a Favorite's tile over Favorites, and a
 * row anywhere else. Before it is over any place it keeps the shape it was picked up in.
 */
export const carriedAs = (dropSlot: DropSlot | null, from: Tab["zone"]): CarriedAs =>
	dropSlot === null
		? from === "Favorite"
			? "Tile"
			: "Row"
		: dropSlot._tag === "Zone" && dropSlot.zone === "Favorite"
			? "Tile"
			: "Row"

/**
 * The tab a drag carries, drawn under the pointer as Arc draws it: lifted off the sidebar on a card, it
 * morphs from a row into a Favorite's tile as it goes over Favorites, and back as it leaves them. The host
 * keeps it on the pointer and draws it over everything (`drag.rs`); `count` is how many picked tabs go with
 * it, and `favorites` how many Favorites there are with it among them, which sizes its tile. It is a picture of the drag alone: the pointer and assistive technology never meet it.
 */
export const DragGhost = (h: H, tab: Tab, drawn: CarriedAs, count: number, favorites: number) =>
	h.div
		.key("drag-ghost")
		.class(NativeClass.dragGhost, drawn === "Tile" && NativeClass.dragGhostTile)
		.attr("aria-hidden", "true")
		.attrs(nativeAttributes({ favorites: String(favorites), matched: tab.id }))
		.children(
			Favicon(h, tab),
			drawn === "Row" && h.span.class(NativeClass.tabTitle).children(titleOf(tab)),
			drawn === "Row" && count > 1 && h.span.class("drag-ghost-count").children(String(count)),
		)

/**
 * The room the Favorites grid makes for a tab carried over it from elsewhere, at `slot`: an empty tile the
 * others spring aside for, which takes the drop where it is.
 */
export const FavoriteGap = (h: H, slot: DropSlot) =>
	h.li
		.key("favorite-gap")
		.class(NativeClass.favoriteGap)
		.attr("aria-hidden", "true")
		.dropTarget({ accepts: [TAB_DRAG], dropEffect: "move" })
		.on("dragover", () => AppMessage.DraggedOver({ slot }))
		.on("drop", ({ data }) => droppedOn(data, slot))

/** The split's tabs among `listed`, in the split's order, when every one of them is there. */
export const splitAmong = (pane: Pane, tab: Tab, listed: ReadonlyArray<Tab>) => {
	const split = splitOf(pane.splits, tab.id)
	if (split === undefined) return undefined
	const members = split.tabs.flatMap((id) => listed.find((each) => each.id === id) ?? [])
	const first = members[0]
	return first === undefined || members.length < split.tabs.length ? undefined : { split, first, members }
}

/**
 * The row for the Today tab at `index` of `listed`: its own, or its split's, drawn where the split's first
 * tab is. The split's other tabs draw nothing; `drawn` remembers which splits are drawn.
 */
const rowOf = (
	h: H,
	tab: Tab,
	index: number,
	listed: ReadonlyArray<Tab>,
	pane: Pane,
	drawn: Set<SplitId>,
) => {
	const found = splitAmong(pane, tab, listed)
	if (found === undefined) return [TabRow(h, tab, index, listed.length, pane)]
	if (drawn.has(found.split.id)) return []
	drawn.add(found.split.id)
	const span = found.members.length
	return [
		SplitRow(
			h,
			found.first,
			found.members,
			pane,
			dropClass(pane.dropSlot, "Today", index, index + span === listed.length, span),
			(box) => DropSlot.cases.Zone.make({ zone: "Today", index: slotIndex(box, index, "y", span) }),
		),
	]
}

/**
 * The Today tabs, with each group's tabs drawn together under its header: where its first tab is, the
 * group's coloured name, and its tabs unless it is collapsed.
 */
export const TodayRows = (h: H, today: ReadonlyArray<Tab>, groups: ReadonlyArray<TabGroup>, pane: Pane) => {
	if (groups.length === 0 && pane.splits.length === 0)
		return today.map((tab, index) => TabRow(h, tab, index, today.length, pane))
	// Index once, preserving sidebar order even when a group was rearranged.
	const byTab = new Map<string, TabGroup>()
	for (const group of groups) for (const id of group.tabs) if (!byTab.has(id)) byTab.set(id, group)
	const grouped = new Map<GroupId, Array<{ each: Tab; at: number }>>()
	today.forEach((each, at) => {
		const group = byTab.get(each.id)
		if (!group) return
		const members = grouped.get(group.id) ?? []
		members.push({ each, at })
		grouped.set(group.id, members)
	})
	const drawn = new Set<GroupId>()
	const splitsDrawn = new Set<SplitId>()
	return today.flatMap((tab, index) => {
		const group = byTab.get(tab.id)
		if (group === undefined) return rowOf(h, tab, index, today, pane, splitsDrawn)
		if (drawn.has(group.id)) return []
		drawn.add(group.id)
		const members = grouped.get(group.id) ?? []
		return [
			h.li
				.class("tab-group", `group-${group.color.toLowerCase()}`, group.collapsed && "collapsed")
				.children(
					h.div.class(NativeClass.tabGroupHeader).children(
						h.button
							.class("tab-group-toggle")
							.attrs({
								"aria-expanded": ariaFlag(!group.collapsed),
								// The count is drawn as a badge: said after the name, not run into it.
								"aria-label": `${group.name}, ${members.length} ${members.length === 1 ? "tab" : "tabs"}`,
								title: group.name,
							})
							.on("click", AppMessage.ClickedGroupHeader({ id: group.id }))
							.children(
								h.span.class("tab-group-dot"),
								h.span.class("tab-group-name").children(group.name),
								h.span.class("tab-group-count").children(String(members.length)),
							),
						h.button
							.class("tab-close")
							.attr("aria-label", `Close the tabs in ${group.name}`)
							.on("click", AppMessage.ClickedCloseGroup({ id: group.id }))
							.children(Icon(h, "close")),
					),
					!group.collapsed &&
						h.ul
							.class("tabs tab-group-tabs")
							.children(
								members.flatMap(({ each, at }) =>
									rowOf(h, each, at, today, pane, splitsDrawn),
								),
							),
				),
		]
	})
}

/** A row of the sidebar's lists. */
export type Row = ReturnType<H["li"]["class"]>
