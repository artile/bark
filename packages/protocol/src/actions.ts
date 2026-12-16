/**
 * Every action the browser has, defined once: the app menu (`apps/shell/src/menu.ts`) builds its items
 * from these and the command palette lists them, so the two cannot drift. The shell runs one by its id.
 */
import { Match, Schema } from "effect"
import type { BrowserState, Tab } from "./index.ts"
import { drawsOwnButtons, hasOverlay, type HostFeature, supports } from "./state.ts"
import { updateBusy, UpdateStatus } from "./updates.ts"
import { nextAddressBar, SIDEBAR_WIDTH } from "./sidebar.ts"
import { clearedToday, MAX_SPLIT_TABS } from "./split.ts"

export const ActionId = Schema.Literals([
	"NewTab",
	"OpenLocation",
	"CloseTab",
	"ReopenClosedTab",
	"DuplicateTab",
	"CopyUrl",
	"CopyMarkdownUrl",
	"OpenInTab",
	"OpenInOtherEngine",
	"ToggleSiteEngine",
	"Reload",
	"ReloadWithoutCache",
	"ClearCache",
	"ClearCacheAndReload",
	"GoBack",
	"GoForward",
	"ZoomIn",
	"ZoomOut",
	"ActualSize",
	"ViewSource",
	"Print",
	"TakeScreenshot",
	"NextTab",
	"PreviousTab",
	"TogglePin",
	"ToggleFavorite",
	"ClearToday",
	"ShowHistory",
	"ShowArchive",
	"NewProfile",
	"NewPrivateProfile",
	"ClosePrivateProfile",
	"NextProfile",
	"PreviousProfile",
	"ToggleSidebar",
	"ResetSidebarWidth",
	"SwitchAddressBar",
	"EditTheme",
	"ImportArcThemes",
	"ShowDownloads",
	"PlayIntro",
	"ShowOnboarding",
	"ShowShortcuts",
	"SendFeedback",
	"ShowSettings",
	"ClearBrowsingData",
	"ToggleFullScreen",
	"PictureInPicture",
	"OpenDevTools",
	"OpenUiDevTools",
	"ImportFromArc",
	"ImportArcShortcuts",
	"ImportBookmarks",
	"ToggleAgentControl",
	"InstallCommandLineTool",
	"NewPullRequestsFolder",
	"FindInPage",
	"FindNext",
	"FindPrevious",
	"MakeDefaultBrowser",
	"NewFolder",
	"SplitView",
	"SeparateSplit",
	"CheckForUpdates",
	"RestartToUpdate",
	"AddExtension",
	"ManageExtensions",
	"ChangeAppIcon",
])
export type ActionId = typeof ActionId.Type

export interface Action {
	readonly id: ActionId
	/** Its name in the app menu, and in the palette unless `actionTitle` knows a more exact one. */
	readonly title: string
	/** Its shortcut as macOS writes it, one key per character (`⇧⌘C`), or `null` when it has none. */
	readonly shortcut: string | null
}

export const ACTIONS: ReadonlyArray<Action> = [
	{ id: "NewTab", title: "New Tab", shortcut: "⌘T" },
	{ id: "OpenLocation", title: "Open Location…", shortcut: "⌘L" },
	{ id: "CloseTab", title: "Close Tab", shortcut: "⌘W" },
	{ id: "ReopenClosedTab", title: "Reopen Closed Tab", shortcut: "⇧⌘T" },
	{ id: "DuplicateTab", title: "Duplicate Tab", shortcut: null },
	{ id: "CopyUrl", title: "Copy URL", shortcut: "⇧⌘C" },
	{ id: "CopyMarkdownUrl", title: "Copy URL as Markdown", shortcut: "⌥⇧⌘C" },
	{ id: "OpenInOtherEngine", title: "Open in Other Browser Engine", shortcut: null },
	{ id: "ToggleSiteEngine", title: "Change Site Engine", shortcut: null },
	{ id: "OpenInTab", title: "Open in Tab", shortcut: "⌘O" },
	{ id: "Reload", title: "Reload", shortcut: "⌘R" },
	{ id: "ReloadWithoutCache", title: "Reload Without Cache", shortcut: "⇧⌘R" },
	{ id: "ClearCache", title: "Clear Cache", shortcut: null },
	{ id: "ClearCacheAndReload", title: "Clear Cache and Hard Reload", shortcut: "⌥⇧⌘R" },
	{ id: "GoBack", title: "Back", shortcut: "⌘[" },
	{ id: "GoForward", title: "Forward", shortcut: "⌘]" },
	{ id: "ZoomIn", title: "Zoom In", shortcut: "⌘+" },
	{ id: "ZoomOut", title: "Zoom Out", shortcut: "⌘-" },
	{ id: "ActualSize", title: "Actual Size", shortcut: "⌘0" },
	{ id: "ViewSource", title: "View Page Source", shortcut: "⌥⌘U" },
	{ id: "Print", title: "Print…", shortcut: "⌘P" },
	{ id: "TakeScreenshot", title: "Take Screenshot", shortcut: "⇧⌘2" },
	{ id: "NextTab", title: "Next Tab", shortcut: "⌃⇥" },
	{ id: "PreviousTab", title: "Previous Tab", shortcut: "⌃⇧⇥" },
	{ id: "TogglePin", title: "Pin or Unpin Tab", shortcut: "⌘D" },
	{ id: "ToggleFavorite", title: "Add to or Remove from Favorites", shortcut: null },
	{ id: "ClearToday", title: "Clear Today", shortcut: null },
	{ id: "ShowHistory", title: "View History", shortcut: "⌘Y" },
	{ id: "ShowArchive", title: "Archive", shortcut: null },
	{ id: "NewProfile", title: "New Profile", shortcut: null },
	{ id: "NewPrivateProfile", title: "New Private Profile", shortcut: "⇧⌘N" },
	{ id: "ClosePrivateProfile", title: "Close Private Profile", shortcut: null },
	{ id: "NextProfile", title: "Next Profile", shortcut: "⌥⌘→" },
	{ id: "PreviousProfile", title: "Previous Profile", shortcut: "⌥⌘←" },
	{ id: "ToggleSidebar", title: "Toggle Sidebar", shortcut: "⌘S" },
	{ id: "ResetSidebarWidth", title: "Reset Sidebar Width", shortcut: null },
	{ id: "SwitchAddressBar", title: "Switch Address Bar Layout", shortcut: null },
	{ id: "EditTheme", title: "Edit Theme…", shortcut: null },
	{ id: "ImportArcThemes", title: "Import Themes from Arc…", shortcut: null },
	{ id: "ShowDownloads", title: "Downloads", shortcut: "⇧⌘J" },
	{ id: "PlayIntro", title: "Replay Intro", shortcut: null },
	{ id: "ShowOnboarding", title: "Welcome to Bark…", shortcut: null },
	{ id: "ShowShortcuts", title: "Keyboard Shortcuts", shortcut: "⌘/" },
	{ id: "SendFeedback", title: "Send Feedback…", shortcut: "⌥⌘F" },
	{ id: "ShowSettings", title: "Settings…", shortcut: "⌘," },
	{ id: "ClearBrowsingData", title: "Clear Browsing Data…", shortcut: "⇧⌘⌫" },
	{ id: "ToggleFullScreen", title: "Toggle Full Screen", shortcut: "⌃⌘F" },
	{ id: "PictureInPicture", title: "Picture in Picture", shortcut: "⌥⌘P" },
	{ id: "OpenDevTools", title: "Developer Tools", shortcut: "⌥⌘I" },
	{ id: "OpenUiDevTools", title: "Browser UI Developer Tools", shortcut: "⌥⇧⌘I" },
	{ id: "ImportFromArc", title: "Import from Arc…", shortcut: null },
	{ id: "ImportArcShortcuts", title: "Import Keyboard Shortcuts from Arc…", shortcut: null },
	{ id: "ImportBookmarks", title: "Import Bookmarks and History…", shortcut: null },
	{ id: "ToggleAgentControl", title: "Allow or Stop Agent Control", shortcut: null },
	{ id: "InstallCommandLineTool", title: "Install Command Line Tool…", shortcut: null },
	{ id: "NewPullRequestsFolder", title: "New Pull Requests Folder", shortcut: null },
	{ id: "FindInPage", title: "Find…", shortcut: "⌘F" },
	{ id: "FindNext", title: "Find Next", shortcut: "⌘G" },
	{ id: "FindPrevious", title: "Find Previous", shortcut: "⇧⌘G" },
	{ id: "MakeDefaultBrowser", title: "Make Bark the Default Browser", shortcut: null },
	{ id: "NewFolder", title: "New Folder", shortcut: "⌥⌘N" },
	{ id: "SplitView", title: "Split View with New Tab", shortcut: "⌃⇧=" },
	{ id: "SeparateSplit", title: "Separate Split View", shortcut: null },
	{ id: "CheckForUpdates", title: "Check for Updates…", shortcut: null },
	{ id: "RestartToUpdate", title: "Restart to Update", shortcut: null },
	{ id: "AddExtension", title: "Add Chrome Extension…", shortcut: null },
	{ id: "ManageExtensions", title: "Bark Store & Extensions…", shortcut: null },
	{ id: "ChangeAppIcon", title: "Change App Icon…", shortcut: null },
]

export const actionOf = (id: ActionId): Action => {
	const action = ACTIONS.find((each) => each.id === id)
	if (action === undefined) throw new Error(`No action is defined for ${id}`)
	return action
}

const activeTabOf = (state: BrowserState): Tab | undefined =>
	state.tabs.find((tab) => tab.id === state.activeTabId)

/** The tabs of the split the tab is in, or none. */
const splitTabsOf = (state: BrowserState, tab: Tab) =>
	state.splits.find((split) => split.tabs.includes(tab.id))?.tabs ?? []

/** Whether the profile on screen is the Private one. */
export const privateOnScreen = (state: BrowserState): boolean =>
	state.profiles.some((each) => each.id === state.activeProfileId && each.private)

/** The actions that are nothing without something a host may lack (`HostFeature`). */
const ACTION_NEEDS = new Map<ActionId, HostFeature>([
	["OpenDevTools", "DevTools"],
	["OpenUiDevTools", "UiDevTools"],
	["ViewSource", "ViewSource"],
	["PictureInPicture", "PictureInPicture"],
	["ToggleAgentControl", "AgentControl"],
	["InstallCommandLineTool", "AgentControl"],
	["ChangeAppIcon", "AppIcon"],
	["CheckForUpdates", "Updates"],
	["RestartToUpdate", "Updates"],
	["AddExtension", "Extensions"],
])

/**
 * Whether this host can run the action at all. One it cannot is offered nowhere: not in the palette, the
 * menus or the shortcuts sheet, where an action that is only unavailable for now still shows.
 */
export const actionSupported = (id: ActionId, state: Pick<BrowserState, "unsupported">): boolean => {
	const needs = ACTION_NEEDS.get(id)
	return needs === undefined || supports(state, needs)
}

/** Whether the action can do anything now: most need an active tab, some more than that. */
export const actionAvailable = (id: ActionId, state: BrowserState): boolean =>
	actionSupported(id, state) && availableNow(id, state)

const availableNow = (id: ActionId, state: BrowserState): boolean => {
	const tab = activeTabOf(state)
	const inPrivate = privateOnScreen(state)
	return Match.value(id)
		.pipe(
			Match.whenOr(
				"NewTab",
				"OpenLocation",
				"NewProfile",
				"NewPrivateProfile",
				"ToggleSidebar",
				"SwitchAddressBar",
				"ToggleFullScreen",
				"OpenUiDevTools",
				"ChangeAppIcon",
				"ShowDownloads",
				"ToggleAgentControl",
				"InstallCommandLineTool",
				"PlayIntro",
				"ShowShortcuts",
				"SendFeedback",
				"ShowSettings",
				"ClearBrowsingData",
				"ClearCache",
				"NewFolder",
				"ManageExtensions",
				() => true,
			),
			Match.whenOr(
				"CloseTab",
				"DuplicateTab",
				"CopyUrl",
				"CopyMarkdownUrl",
				"Reload",
				"ReloadWithoutCache",
				"ClearCacheAndReload",
				"ZoomIn",
				"ZoomOut",
				"ActualSize",
				"ViewSource",
				"Print",
				"TakeScreenshot",
				"TogglePin",
				"ToggleFavorite",
				"PictureInPicture",
				"OpenDevTools",
				"FindInPage",
				"FindNext",
				"FindPrevious",
				() => tab !== undefined,
			),
			Match.when(
				"OpenInOtherEngine",
				() => !inPrivate && tab !== undefined && state.engineTrial?.origin != null,
			),
			Match.when(
				"ToggleSiteEngine",
				() =>
					!inPrivate &&
					tab !== undefined &&
					(state.engineTrial?.current === "WebKit" || state.engineTrial?.sameWindow === true) &&
					state.engineTrial.origin !== null,
			),
			Match.when("ReopenClosedTab", () => state.closedTabs > 0),
			Match.when("ImportArcShortcuts", () => state.platform === "darwin" && !inPrivate),
			Match.when("ClosePrivateProfile", () => state.profiles.some((each) => each.private)),
			// The Private profile keeps nothing: no Archive, no theme of its own, nothing brought in from Arc,
			// and no live folder signed in to GitHub.
			Match.whenOr(
				"EditTheme",
				"ImportArcThemes",
				"ImportFromArc",
				"ImportBookmarks",
				"ShowOnboarding",
				"ShowHistory",
				"ShowArchive",
				() => !inPrivate,
			),
			// Peek's page, kept as a tab; a Little Arc's moves into the main window before this is asked.
			Match.when("OpenInTab", () => hasOverlay(state, "Peek")),
			// Favorites stay out of splits: their grid has no row to draw one in.
			Match.when(
				"SplitView",
				() =>
					tab !== undefined &&
					tab.zone !== "Favorite" &&
					splitTabsOf(state, tab).length < MAX_SPLIT_TABS,
			),
			Match.when("SeparateSplit", () => tab !== undefined && splitTabsOf(state, tab).length > 1),
			Match.when("GoBack", () => tab?.canGoBack === true),
			Match.when("GoForward", () => tab?.canGoForward === true),
			Match.whenOr("NextTab", "PreviousTab", () => tab !== undefined && state.tabs.length > 1),
			Match.when("NextProfile", () => state.profiles.at(-1)?.id !== state.activeProfileId),
			Match.when("PreviousProfile", () => state.profiles.at(0)?.id !== state.activeProfileId),
			Match.when(
				"ClearToday",
				() => clearedToday(state.tabs, state.splits, state.activeTabId).length > 0,
			),
			Match.when("MakeDefaultBrowser", () => !state.defaultBrowser),
			// A check the user started already says how it goes at the sidebar's foot; a quiet one running is
			// joined, and from then on says how it goes too. With an update ready, checking shows the sidebar,
			// where Restart to Update is.
			Match.when("CheckForUpdates", () => !(state.update.manual && updateBusy(state.update.status))),
			Match.when("RestartToUpdate", () => UpdateStatus.guards.Ready(state.update.status)),
		)
		.pipe(
			// Nothing installed while the Private profile is open would stay.
			Match.when("AddExtension", () => !inPrivate),
			Match.when(
				"ResetSidebarWidth",
				() => state.sidebarVisible && state.sidebarWidth !== SIDEBAR_WIDTH,
			),
			// One per profile: a second would show the same pull requests.
			Match.when(
				"NewPullRequestsFolder",
				() =>
					!inPrivate &&
					!state.liveFolders.some(
						(folder) =>
							folder.profile === state.activeProfileId &&
							folder.source === "GitHubPullRequests",
					),
			),
			Match.exhaustive,
		)
}

/** The action's name for the tab it would act on: `Unpin Tab` rather than `Pin or Unpin Tab`. */
export const actionTitle = Match.fn((action: Action, _state: BrowserState) => action.id).pipe(
	Match.when("OpenInOtherEngine", (_, action, state) =>
		Match.value(state.engineTrial?.current).pipe(
			Match.when("WebKit", () => "Open in Chromium"),
			Match.when("Chromium", () => "Open in WebKit"),
			Match.when(undefined, () => action.title),
			Match.exhaustive,
		),
	),
	Match.when("ToggleSiteEngine", (_id, _action, state) =>
		state.engineTrial?.siteEngine === "WebKit"
			? "Use Chromium for This Site"
			: "Use WebKit for This Site",
	),
	Match.when("TogglePin", (_id, _action, state) =>
		activeTabOf(state)?.zone === "Pinned" ? "Unpin Tab" : "Pin Tab",
	),
	Match.when("ToggleFavorite", (_id, _action, state) =>
		activeTabOf(state)?.zone === "Favorite" ? "Remove from Favorites" : "Add to Favorites",
	),
	Match.when("SwitchAddressBar", (_id, _action, state) =>
		Match.value(nextAddressBar(state.addressBar, drawsOwnButtons(state.windowButtons))).pipe(
			Match.when("Sidebar", () => "Move Address Bar to Sidebar"),
			Match.when("TopBar", () => "Move Address Bar to Top"),
			Match.when("Unified", () => "Use Unified Top Bar"),
			Match.exhaustive,
		),
	),
	Match.when("ToggleAgentControl", (_id, _action, state) =>
		state.agent.enabled ? "Turn Off Agent Control" : "Turn On Agent Control",
	),
	Match.orElse((_, action) => action.title),
)
