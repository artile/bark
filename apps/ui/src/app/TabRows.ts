/**
 * The sidebar's tab rows (`App.ts`): the Favorites' tiles, the Today and Pinned tabs' rows, a split's one
 * row, and Today's groups. Each row is a drag source and a drop target, and says where a drop on it lands.
 * Rows are kept between renders while nothing they draw from changed (`row-cache.ts`).
 */
import {
	BrowserState,
	FolderId,
	GroupId,
	hexOfHsl,
	type Split,
	SplitId,
	splitOf,
	type Tab,
	TAB_NAME_MAX,
	type TabGroup,
	TabId,
} from "@bark/protocol"
import { Match } from "effect"
import { AgentOrb, type OrbLook } from "../AgentOrb.ts"
import { Favicon, Icon } from "../Icon.ts"
import { Dragged, DropSlot, slotOnPinnedTab } from "../pinned.ts"
import { makeRowCache } from "../row-cache.ts"
import { TAB_DRAG } from "../SplitDrop.ts"
import { titleOf } from "../tabs.ts"
import { accentOf, iconTone, shownTheme, tintStyle } from "../theme.ts"
import { AppMessage, FOLDER_DRAG, type H, TabNameInput } from "./def.ts"

/** What a drop of the sidebar's own drag on `slot` says: the tab or folder it carries, landing there. */
export const droppedOn = (data: Readonly<Record<string, string>>, slot: DropSlot) => {
	const tab = data[TAB_DRAG]
	const folder = data[FOLDER_DRAG]
	if (tab !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Tab.make({ id: TabId.make(tab) }), slot })
	if (folder !== undefined)
		return AppMessage.Dropped({ item: Dragged.cases.Folder.make({ id: FolderId.make(folder) }), slot })
	return undefined
}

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
 * one when the arrangement changes. `style` is the row's own inline style: a builder's `.style` replaces
 * the one before it, so the row's goes in here with the transition's name rather than ahead of it.
 */
const DraggableTab = <B extends ReturnType<H["li"]["class"]>>(
	builder: B,
	tab: Tab,
	slotAt: (box: Box) => DropSlot,
	named: boolean,
	style: Readonly<Record<string, string>> = {},
) =>
	TabDragSource(builder, tab)
		.dropTarget({
			accepts: tab.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attr("data-tab", tab.id)
		.style({ ...style, viewTransitionName: named ? `tab-${tab.id}` : "none" })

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
			accepts: slot._tag === "Zone" ? [TAB_DRAG] : [TAB_DRAG, FOLDER_DRAG],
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
	readonly dropSlot: DropSlot | null
	/** What is being dragged in the active pane. */
	readonly dragging: Dragged | null
	/** The folder whose name is being edited, in the active pane, and the name typed so far. */
	readonly renaming: FolderId | null
	readonly folderName: string | null
	/** The tab whose name is being edited, in the active pane, and the name typed so far. */
	readonly renamingTab: TabId | null
	readonly tabName: string | null
	/** The tabs agents are acting on, which are marked. */
	readonly driving: ReadonlyArray<TabId>
	/** How the mark on those tabs is coloured. */
	readonly orb: OrbLook
	/** Whether the tab or folder of this id glides when the arrangement changes. */
	readonly named: (id: string) => boolean
	/** Every split, each drawn as one row where its first tab is. */
	readonly splits: ReadonlyArray<Split>
}

/**
 * What a row draws from beyond its tab, in the order its cache compares them: whether it is the active
 * tab, marked as driven, named for the glide, and the drop line on it. Not `h`, which is new every
 * render: a row is elements alone, whose builders do not keep it, so one drawn with an earlier `h` is
 * still good.
 */
const rowDeps = (tab: Tab, pane: Pane, drop: string | false) => [
	tab.id === pane.activeTabId,
	tab.id === pane.renamingTab && `edit:${pane.tabName ?? ""}`,
	drivenOf(pane, tab) && `${pane.orb.color}|${pane.orb.light}`,
	pane.named(tab.id),
	drop,
]

const keptFavorites = makeRowCache<Row>()

const keptToday = makeRowCache<Row>()

const keptPinned = makeRowCache<Row>()

export const FavoriteTile = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Favorite", index, index === count - 1)
	return keptFavorites(tab.id, tab, [...rowDeps(tab, pane, drop), index], () =>
		FavoriteTileOf(h, tab, index, pane, drop),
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
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				tab.tint !== null && "tinted",
				tone === "Light" && "icon-light",
				tone === "Dark" && "icon-dark",
				drop,
			),
		tab,
		(box) => DropSlot.cases.Zone.make({ zone: "Favorite", index: slotIndex(box, index, "x") }),
		pane.named(tab.id),
		tab.tint === null ? {} : tintStyle(tab.tint),
	).children(
		h.button
			.class("favorite-select")
			.attrs({
				title: titleOf(tab),
				"aria-label": titleOf(tab),
				"aria-current": tab.id === pane.activeTabId ? "page" : undefined,
			})
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(Favicon(h, tab)),
	)
}

/** The mark on a tab an agent is acting on, which says so to the pointer and to a screen reader. */
const AgentMark = (h: H, pane: Pane) =>
	h.span
		.class("tab-agent")
		.attrs({
			role: "img",
			title: "An agent is acting on this tab",
			"aria-label": "An agent is acting on this tab",
		})
		.children(AgentOrb(h, pane.orb))

/** Whether an agent is acting on the tab, which the sidebar marks so the user can see it. */
const drivenOf = (pane: Pane, tab: Tab) => pane.driving.includes(tab.id)

/** How the agent orb is coloured: the window theme's accent, drawn for its light or dark sidebar. */
export const orbLookOf = (browser: BrowserState | null): OrbLook => {
	const { backdrop } = shownTheme(browser)
	return { color: hexOfHsl(accentOf(backdrop)), light: backdrop.scheme === "Light" }
}

/** A Today tab's row: dropping on its top half lands before it. */
const TabRow = (h: H, tab: Tab, index: number, count: number, pane: Pane) => {
	const drop = dropClass(pane.dropSlot, "Today", index, index === count - 1)
	return keptToday(tab.id, tab, [...rowDeps(tab, pane, drop), index], () =>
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
) => {
	const drop = pinnedDropClass(pane.dropSlot, folder, index, index === count - 1, tab.id)
	return keptPinned(tab.id, tab, [...rowDeps(tab, pane, drop), folder, index, pane.dragging], () =>
		TabRowOf(h, tab, pane, drop, (box) =>
			slotOnPinnedTab(tab, folder, index, fractionOf(box), pane.dragging),
		),
	)
}

const TabRowOf = (h: H, tab: Tab, pane: Pane, drop: string | false, slotAt: (box: Box) => DropSlot) =>
	DraggableTab(
		h.li
			.key(tab.id)
			.class(
				"tab",
				tab.id === pane.activeTabId && "active",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
				drop,
			),
		tab,
		slotAt,
		pane.named(tab.id),
	).children(
		...(pane.renamingTab === tab.id
			? [h.span.class("tab-rename").children(Favicon(h, tab), TabNameField(h, tab, pane.tabName))]
			: TabRowContent(h, tab, pane)),
	)

/** A tab row's button, with its icon and title, its speaker, and its close button. */
const TabRowContent = (h: H, tab: Tab, pane: Pane) => {
	// Closing a Pinned tab puts it to sleep where it is; then, as in Arc, its × folds into a − that unpins it.
	const removes = tab.zone === "Pinned" && tab.asleep
	return [
		h.button
			.class("tab-select")
			.attrs({ title: tab.url, "aria-current": tab.id === pane.activeTabId ? "page" : undefined })
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.on("dblclick", () =>
				tab.zone === "Pinned" ? AppMessage.DoubleClickedTab({ id: tab.id }) : undefined,
			)
			.children(
				Favicon(h, tab),
				h.span.class("tab-title").children(titleOf(tab)),
				drivenOf(pane, tab) && AgentMark(h, pane),
			),
		TabSound(h, tab),
		h.button
			.class("tab-close", removes && "removes")
			.attrs({
				"aria-label": removes ? `Unpin ${titleOf(tab)}` : `Close ${titleOf(tab)}`,
				title: removes ? "Unpin Tab" : "Close Tab",
			})
			.on(
				"click",
				removes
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

/** The speaker on a row whose page is making sound, or is muted: a click mutes it, or lets it be heard. */
const TabSound = (h: H, tab: Tab) =>
	(tab.audible || tab.muted) &&
	h.button
		.class("tab-sound", tab.muted && "muted")
		.attrs({
			"aria-label": tab.muted ? `Unmute ${titleOf(tab)}` : `Mute ${titleOf(tab)}`,
			title: tab.muted ? "Unmute Tab" : "Mute Tab",
		})
		.on("mousedown", () => undefined, { preventDefault: "always" })
		.on("click", AppMessage.ClickedTabSound({ id: tab.id }))
		.children(
			h.span
				.class("speaker")
				.attr("aria-hidden", "true")
				.children(
					h.span.class("speaker-cone"),
					h.span.class("speaker-wave", "near"),
					h.span.class("speaker-wave", "middle"),
					h.span.class("speaker-wave", "far"),
					h.span.class("speaker-slash"),
				),
		)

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
				"split-part",
				tab.id === pane.activeTabId && "focused",
				drivenOf(pane, tab) && "driven",
				tab.loading && "loading",
			),
		tab,
	).children(
		h.button
			.class("tab-select")
			.attrs({
				title: tab.url,
				"aria-label": titleOf(tab),
				"aria-current": tab.id === pane.activeTabId ? "page" : undefined,
			})
			.attr("data-select-tab", tab.id)
			.on("click", AppMessage.ClickedTab({ id: tab.id }))
			.children(
				Favicon(h, tab),
				h.span.class("tab-title").children(titleOf(tab)),
				drivenOf(pane, tab) && AgentMark(h, pane),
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
		.class("tab", "split-row", members.some((tab) => tab.id === pane.activeTabId) && "active", drop)
		.dropTarget({
			accepts: first.zone === "Pinned" ? [TAB_DRAG, FOLDER_DRAG] : [TAB_DRAG],
			dropEffect: "move",
		})
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.attrs({ "data-tab": first.id, "aria-label": "Split View" })
		.style({ viewTransitionName: pane.named(first.id) ? `tab-${first.id}` : "none" })
		.children(h.ul.class("split-parts").children(members.map((tab) => SplitPart(h, tab, pane))))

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
	const drawn = new Set<GroupId>()
	const splitsDrawn = new Set<SplitId>()
	return today.flatMap((tab, index) => {
		const group = groups.find((each) => each.tabs.includes(tab.id))
		if (group === undefined) return rowOf(h, tab, index, today, pane, splitsDrawn)
		if (drawn.has(group.id)) return []
		drawn.add(group.id)
		const members = today.flatMap((each, at) => (group.tabs.includes(each.id) ? [{ each, at }] : []))
		return [
			h.li
				.class("tab-group", `group-${group.color.toLowerCase()}`, group.collapsed && "collapsed")
				.children(
					h.div.class("tab-group-header").children(
						h.button
							.class("tab-group-toggle")
							.attrs({ "aria-expanded": String(!group.collapsed), title: group.name })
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
