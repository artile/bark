/**
 * The browser UI's root component as its parts see it (`App.ts`): its messages, its Model, its definition
 * and the `h` its views take, and the elements its Commands find by ref.
 */
import { SidebarResize } from "../sidebar-resize.ts"
import {
	AppMenu,
	BrowserState,
	FloatingEdge,
	FolderId,
	GroupId,
	LiveFolderId,
	ProfileId,
	Rect,
	SplitId,
	TabId,
	UpdatedCardRow,
	WindowButton,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Dragged, DropSlot } from "../pinned.ts"

/** The drag type a Pinned folder carries while it is dragged. */
export const FOLDER_DRAG = "application/x-bark-folder"
/** The drag type another profile's Favorite carries: only the Favorites grid takes it. */
export const SHARED_DRAG = "application/x-bark-shared-favorite"

export const AppMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedAddress: {},
	ClickedCopyLink: {},
	CompletedWaitAfterCopy: {},
	ClickedSiteControls: {},
	CompletedMeasureSiteControls: { anchor: Schema.NullOr(Rect) },
	ClickedPinnedExtension: { id: Schema.String },
	CompletedMeasurePinnedExtension: { id: Schema.String, anchor: Schema.NullOr(Rect) },
	ClickedTab: { id: TabId },
	ClickedSharedFavorite: { id: TabId },
	StartedDraggingSharedFavorite: { id: TabId },
	/** ⌘-click on a tab: picks it or lets it go, with the open tab picked too when picking starts. */
	CommandClickedTab: { id: TabId },
	/** ⇧-click on a tab: picks every row from the last one picked to it. */
	ShiftClickedTab: { id: TabId },
	/** Escape while tabs are picked, which lets them go. */
	PressedEscapeWithPicks: {},
	ExpiredSelecting: {},
	ClickedCloseTab: { id: TabId },
	ClickedRemoveTab: { id: TabId },
	ClickedPinHome: { id: TabId },
	EnteredPinHome: { id: TabId },
	LeftPinHome: { id: TabId },
	ClickedTabSound: { id: TabId },
	MiddleClickedTab: { id: TabId },
	RightClickedTab: { id: TabId, x: Schema.Finite, y: Schema.Finite },
	ClickedNewTab: {},
	ClickedReopenClosedTab: {},
	ClickedNew: {},
	CompletedMeasureNew: { anchor: Schema.NullOr(Rect) },
	RightClickedProfile: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	ClickedProfileHeader: { id: ProfileId },
	ClickedProfileMore: { id: ProfileId, x: Schema.Finite, y: Schema.Finite },
	PressedEnterOnProfileHeader: { id: ProfileId },
	PressedRenameOnProfileHeader: { id: ProfileId },
	CompletedMeasureProfileHeader: { id: ProfileId, anchor: Schema.NullOr(Rect) },
	SwipedToProfile: { id: ProfileId },
	/** A mouse wheel turned sideways, or with Shift, over the sidebar went past a line (`space-switch.ts`). */
	TurnedWheelToProfile: { id: ProfileId },
	/** A dragged tab is over the sidebar's left (`Previous`) or right (`Next`) edge. */
	DraggedToSidebarEdge: { edge: Schema.Literals(["Previous", "Next"]) },
	/** The dragged tab stayed at the sidebar's edge for `EDGE_HOLD_MS`. */
	CompletedWaitAtSidebarEdge: {},
	/** The shell has not answered a dropped tab's move in `LANDING_MS`, so its card goes on its own. */
	CompletedWaitForLanding: {},
	/** The drag left every place in the sidebar that takes it, for the page or past the window. */
	DraggedOverNothing: {},
	/** A dragged tab is over a profile's icon in the bottom bar, which takes it there. */
	DraggedOverProfile: { id: ProfileId },
	/** A tab was dropped on a profile's icon in the bottom bar. */
	DroppedOnProfile: { id: ProfileId, tab: TabId },
	ClickedClearToday: {},
	ClickedToggleSidebar: {},
	PressedSidebarEdge: { at: Schema.Finite },
	DraggedSidebarEdge: { dx: Schema.Finite, at: Schema.Finite },
	ReleasedSidebarEdge: {},
	DoubleClickedSidebarEdge: {},
	ClickedBack: {},
	ClickedForward: {},
	ClickedReload: {},
	/** A narrow sidebar's "…", at the pointer. */
	ClickedNavigationMore: { x: Schema.Finite, y: Schema.Finite },
	ClickedWindowButton: { button: WindowButton },
	/** One of the unified top bar's menus, or its menu button (`null`) while the window is too narrow. */
	ClickedAppMenu: { menu: Schema.NullOr(AppMenu) },
	CompletedMeasureAppMenu: { menu: Schema.NullOr(AppMenu), anchor: Schema.NullOr(Rect) },
	ClickedStopAgents: {},
	ClickedRestartToUpdate: {},
	ClickedDismissUpdatedCard: {},
	ClickedUpdatedCardRow: { row: UpdatedCardRow },
	ClickedGroupHeader: { id: GroupId },
	ClickedCloseGroup: { id: GroupId },
	ClickedModCommand: { profile: ProfileId, id: Schema.String, command: Schema.String },
	ClickedModProvider: {
		profile: ProfileId,
		id: Schema.String,
		action: Schema.Literals(["Install", "Open"]),
	},
	ClickedModRefresh: { profile: ProfileId, id: Schema.String },
	ClickedModLink: { profile: ProfileId, id: Schema.String, url: Schema.String },
	ClickedLiveFolderHeader: { id: LiveFolderId },
	ClickedLiveFolderItem: { id: LiveFolderId, url: Schema.String },
	ClickedLiveFolderKey: { id: LiveFolderId },
	RightClickedLiveFolder: { id: LiveFolderId, x: Schema.Finite, y: Schema.Finite },
	StartedDraggingTab: { id: TabId },
	StartedDraggingFolder: { id: FolderId },
	EndedDragging: {},
	DraggedOver: { slot: DropSlot },
	Dropped: { item: Dragged, slot: DropSlot },
	ClickedFolderHeader: { id: FolderId },
	RightClickedFolder: { id: FolderId, x: Schema.Finite, y: Schema.Finite },
	DoubleClickedFolderName: { id: FolderId },
	TypedFolderName: { value: Schema.String },
	PressedEnterInFolderName: {},
	PressedEscapeInFolderName: {},
	BlurredFolderName: {},
	DoubleClickedTab: { id: TabId },
	TypedTabName: { value: Schema.String },
	PressedEnterInTabName: {},
	PressedEscapeInTabName: {},
	BlurredTabName: {},
	ClickedSpace: {},
	EnteredBucket: {},
	LeftBucket: {},
	CompletedHoverIntent: {},
	ClickedBucket: {},
	ClickedFeedback: {},
	CompletedMeasureBucket: { anchor: Schema.NullOr(Rect), expanded: Schema.Boolean },
	EnteredFolderHeader: { id: FolderId },
	LeftFolderHeader: { id: FolderId },
	CompletedFolderHoverIntent: {},
	CompletedMeasureFolderHeader: { id: FolderId, anchor: Schema.NullOr(Rect) },
	PressedSplitDivider: { id: SplitId, index: Schema.Int },
	DraggedSplitDivider: { dx: Schema.Finite, room: Schema.Finite },
	ReleasedSplitDivider: {},
	DoubleClickedSplitDivider: { id: SplitId },
	ClickedReloadTab: { id: TabId },
	ClickedCloseSidePanel: {},
	/** The pointer came into the strip at the hidden sidebar's edge of the window (`floating-sidebar.ts`). */
	EnteredSidebarStrip: {},
	LeftSidebarStrip: { x: Schema.Finite, y: Schema.Finite },
	/** The pointer came into the window, or left it, while the sidebar is hidden: where it was then. */
	EnteredWindow: { x: Schema.Finite, y: Schema.Finite },
	LeftWindow: { x: Schema.Finite, y: Schema.Finite },
	/** The pointer came back over the floating sidebar or its slack, or went off them. */
	EnteredFloatingSidebar: {},
	LeftFloatingSidebar: { x: Schema.Finite, y: Schema.Finite },
	/** The pointer rested at the hidden sidebar's edge, or beside it, for the wait it asked for. */
	CompletedWaitAtHiddenEdge: {},
})

export type AppMessage = typeof AppMessage.Type

/** The sliders button, which the site controls' arrow points at. */
export const SiteControlsButton = Html.ref("App.siteControls", "button")

export const NewMenuButton = Html.ref("App.newMenu", "button")
/** A profile's name above its Pinned tabs, which the name and icon editor stands beside. */
export const profileHeaderButton = (id: string) => Html.ref(`App.profileHeader.${id}`, "button")

/**
 * The unified top bar's menus, each opened under its own button, and the one button for all of them. A ref
 * is found by its name, so each call for one menu names the same button.
 */
export const appMenuButton = (menu: AppMenu) => Html.ref(`App.appMenu.${menu}`, "button")

export const AllMenusButton = Html.ref("App.appMenu", "button")

/** A pinned extension's button in the address bar, whose popup hangs from it. */
export const pinnedExtensionButton = (id: string) => Html.ref(`App.extension.${id}`, "button")

/** The Pinned folder's name being typed, which the sidebar edits in place of the name. */
export const FolderNameInput = Html.ref("App.folderName", "input")

/** The Favorite or Pinned tab's name being typed (Rename Tab…), in place of its title. */
export const TabNameInput = Html.ref("App.tabName", "input")

export const AppModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** The tab or folder being dragged around the sidebar, which shows the empty zones it could land in. */
	dragging: Schema.NullOr(Dragged),
	/** Another profile's Favorite being dragged, which only Favorites take: no other place opens up for it. */
	draggingShared: Schema.NullOr(TabId),
	/** Where the dragged tab would land, drawn as a line between tabs. */
	dropSlot: Schema.NullOr(DropSlot),
	/** A drag of the sidebar's edge underway (`sidebar-resize.ts`). */
	resize: Schema.NullOr(SidebarResize),
	/** The split whose divider right of pane `index` is being dragged, and its shares when it was pressed. */
	splitResize: Schema.NullOr(
		Schema.Struct({ id: SplitId, index: Schema.Int, from: Schema.Array(Schema.Finite) }),
	),
	/** Whether the address bar's copy button shows that it just copied. */
	copiedLink: Schema.Boolean,
	/** How many times Reload was clicked: each click draws its arrow anew, so it turns once more. */
	reloads: Schema.Int,
	/** Whether the pointer is on the bucket, which peeks at the downloads once it has rested there. */
	hoveringBucket: Schema.Boolean,
	/** The Pinned folder whose header the pointer is on, which previews it once it has rested there. */
	hoveredFolder: Schema.NullOr(FolderId),
	/**
	 * The folder whose rest is being timed: only one collapsed when the pointer came onto it, and no longer
	 * once its header is pressed, so a click that collapses an open folder does not pop its preview.
	 */
	folderIntent: Schema.NullOr(FolderId),
	/**
	 * The tab just clicked, drawn selected at once rather than a round trip to the shell later, until the
	 * shell's state selects it too (or it is gone).
	 */
	selecting: Schema.NullOr(Schema.Struct({ id: TabId, from: Schema.NullOr(TabId) })),
	/** The folder whose name is being edited here: `BrowserState.renamingFolder` until it is done. */
	renaming: Schema.NullOr(FolderId),
	/** The name typed so far, or `null` while it is the folder's own. */
	folderName: Schema.NullOr(Schema.String),
	/**
	 * The folder whose new name was just sent: until the shell stops naming it in `renamingFolder`, it is
	 * not edited again.
	 */
	renamed: Schema.NullOr(FolderId),
	/** The tab whose name is being edited here: `BrowserState.renamingTab` until it is done. */
	renamingTab: Schema.NullOr(TabId),
	/** The tab's name typed so far, or `null` while it is the tab's own. */
	tabName: Schema.NullOr(Schema.String),
	/** The tab whose new name was just sent: not edited again until the shell stops naming it. */
	renamedTab: Schema.NullOr(TabId),
	/**
	 * The Pinned tab away from its pinned page whose icon the pointer is on: its row shows the pinned page's
	 * icon and "Back to Pinned URL" under its title, as Arc's does.
	 */
	pinHover: Schema.NullOr(TabId),
	/**
	 * The Pinned and Today tabs picked with ⌘-click and ⇧-click (`picks.ts`), which drag together and share
	 * one menu, and the row a ⇧-click extends from.
	 */
	picks: Schema.Struct({ ids: Schema.Array(TabId), anchor: Schema.NullOr(TabId) }),
	/**
	 * The picks a drag carries, in the sidebar's order, from when it started: they go along even once the
	 * drag has gone over to another profile, whose picks they are not.
	 */
	dragPicks: Schema.Array(TabId),
	/** The profile a dragged tab came from: its icon takes no drop, and its tabs fold only with their own. */
	dragFrom: Schema.NullOr(ProfileId),
	/** The sidebar edge a dragged tab is held at, which goes to the profile beside it after `EDGE_HOLD_MS`. */
	edgeHold: Schema.NullOr(Schema.Literals(["Previous", "Next"])),
	/** The profile's icon a dragged tab is over, which lights to say a drop there moves it. */
	dropProfile: Schema.NullOr(ProfileId),
	/**
	 * A dropped tab whose move the shell has yet to answer: its card stays where it was let go, in the shape
	 * it had over `slot`, until the tab's new row or tile comes in to fly from it.
	 */
	landing: Schema.NullOr(Schema.Struct({ id: TabId, slot: DropSlot, lifted: Schema.Array(TabId) })),
	/** Where the pointer has the hidden sidebar's edge: waiting to bring it out, or keeping it out. */
	edge: FloatingEdge,
})

export type AppModel = typeof AppModel.Type

export const AppDef = Html.component({ name: "App", model: AppModel, message: AppMessage })

export type H = Component.Helper<typeof AppDef>

/** The downloads' bucket at the sidebar's foot, where the downloads peek out from. */
export const BucketButton = Html.ref("App.bucket", "button")

/** The header of the folder the pointer is on (`hoveredFolder`), where its preview opens from. */
export const HoveredFolderHeader = Html.ref("App.folderHeader", "div")
