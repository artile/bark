/**
 * The macOS menu bar under Rune (`native/macos/Menu.swift`): the app's menus, built from the browser's actions
 * (`ACTIONS`) and sent to the native process whole, again whenever what they show changes. An action this
 * host cannot run is left out; one it cannot run now shows dimmed.
 *
 * Their shortcuts are shown, and are the keyboard's (`shortcut` in `AppHost.swift`), which runs each once: the
 * menu bar never acts on a key itself. Picking an item runs its action as its shortcut would.
 */
import {
	type ActionId,
	actionAvailable,
	actionOf,
	actionSupported,
	actionTitle,
	type BrowserState,
} from "@bark/protocol"
import { Effect } from "effect"

/** What AppKit does itself, by the name `Menu.swift` knows it by. */
type Role =
	| "about"
	| "services"
	| "hide"
	| "hideOthers"
	| "unhide"
	| "quit"
	| "undo"
	| "redo"
	| "cut"
	| "copy"
	| "paste"
	| "pasteAndMatchStyle"
	| "delete"
	| "selectAll"
	| "startSpeaking"
	| "stopSpeaking"
	| "minimize"
	| "zoom"
	| "front"

export type NativeMenuItem =
	| {
			readonly kind: "action"
			readonly action: ActionId
			readonly title: string
			readonly shortcut: string | null
			readonly enabled: boolean
	  }
	/** Goes to the tab or the profile at `index` in the sidebar (-1 is the last), as ⌘1 to ⌘9 and ⌃1 to ⌃9 do. */
	| {
			readonly kind: "select"
			readonly target: "tab" | "profile"
			readonly index: number
			readonly title: string
			readonly shortcut: string
			readonly checked: boolean
	  }
	| { readonly kind: "role"; readonly role: Role; readonly title: string; readonly shortcut: string | null }
	| { readonly kind: "submenu"; readonly title: string; readonly items: ReadonlyArray<NativeMenuItem> }
	| { readonly kind: "separator" }

/** `special` is the menu AppKit keeps as the app's, its windows' or its help's. */
export interface NativeMenu {
	readonly title: string
	readonly special?: "app" | "window" | "help"
	readonly items: ReadonlyArray<NativeMenuItem>
}

const separator: NativeMenuItem = { kind: "separator" }
const role = (name: Role, title: string, shortcut: string | null = null): NativeMenuItem => ({
	kind: "role",
	role: name,
	title,
	shortcut,
})

/** As in Arc: ⌘1 to ⌘8 go to the tab at that place in the sidebar, and ⌘9 to the last one. */
const TAB_SHORTCUTS = 8
/** And ⌃1 to ⌃9 go to the profile at that place, as Arc's do to its spaces. */
const PROFILE_SHORTCUTS = 9

/** Without separators at either end or two together, which a left-out action would leave. */
const tidy = (items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> =>
	items.filter(
		(item, at) =>
			item.kind !== "separator" ||
			(at > 0 && at < items.length - 1 && items[at - 1]?.kind !== "separator"),
	)

/** The app's menus as the menu bar shows them for `state`. Bark's own menu is first. */
export const appMenuOf = (state: BrowserState): ReadonlyArray<NativeMenu> => {
	const item = (id: ActionId, title?: string): ReadonlyArray<NativeMenuItem> =>
		actionSupported(id, state)
			? [
					{
						kind: "action",
						action: id,
						title: title ?? actionTitle(actionOf(id), state),
						shortcut:
							state.shortcuts?.[id] === undefined
								? actionOf(id).shortcut
								: (state.shortcuts[id]?.[0] ?? null),
						enabled: actionAvailable(id, state),
					},
				]
			: []
	const submenu = (title: string, items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> => {
		const shown = tidy(items)
		return shown.length === 0 ? [] : [{ kind: "submenu", title, items: shown }]
	}
	const tabs: ReadonlyArray<NativeMenuItem> = [
		...Array.from({ length: TAB_SHORTCUTS }, (_, index): NativeMenuItem => ({
			kind: "select",
			target: "tab",
			index,
			title: `Tab ${index + 1}`,
			shortcut: `⌘${index + 1}`,
			checked: false,
		})),
		{ kind: "select", target: "tab", index: -1, title: "Last Tab", shortcut: "⌘9", checked: false },
	]
	const profiles = state.profiles.slice(0, PROFILE_SHORTCUTS).map((each, index): NativeMenuItem => ({
		kind: "select",
		target: "profile",
		index,
		title: each.name,
		shortcut: `⌃${index + 1}`,
		checked: each.id === state.activeProfileId,
	}))
	const menus: ReadonlyArray<NativeMenu> = [
		{
			title: "Bark",
			special: "app",
			items: [
				role("about", "About Bark"),
				...item("CheckForUpdates"),
				...item("RestartToUpdate"),
				separator,
				...item("ShowSettings"),
				...item("ChangeAppIcon"),
				...item("ClearBrowsingData"),
				...item("MakeDefaultBrowser"),
				separator,
				role("services", "Services"),
				separator,
				role("hide", "Hide Bark", "⌘H"),
				role("hideOthers", "Hide Others", "⌥⌘H"),
				role("unhide", "Show All"),
				separator,
				// Not straight to `terminate:` unasked: ⌘Q asks first, as Arc does (`Leaving` in `AppHost.swift`).
				role("quit", "Quit Bark", "⌘Q"),
			],
		},
		{
			title: "File",
			items: [
				...item("NewTab"),
				...item("NewPrivateProfile"),
				...item("OpenLocation"),
				separator,
				...item("CloseTab"),
				...item("ReopenClosedTab"),
				...item("DuplicateTab"),
				...item("CopyUrl"),
				...item("CopyMarkdownUrl"),
				...item("TakeScreenshot"),
				...item("OpenInTab"),
				separator,
				...item("Print"),
				separator,
				...item("ImportFromArc"),
				...item("ImportArcShortcuts"),
				...item("ImportBookmarks"),
			],
		},
		{
			title: "Edit",
			items: [
				role("undo", "Undo", "⌘Z"),
				role("redo", "Redo", "⇧⌘Z"),
				separator,
				role("cut", "Cut", "⌘X"),
				role("copy", "Copy", "⌘C"),
				role("paste", "Paste", "⌘V"),
				role("pasteAndMatchStyle", "Paste and Match Style", "⌥⇧⌘V"),
				role("delete", "Delete"),
				role("selectAll", "Select All", "⌘A"),
				separator,
				...submenu("Find", [...item("FindInPage"), ...item("FindNext"), ...item("FindPrevious")]),
				separator,
				...submenu("Speech", [
					role("startSpeaking", "Start Speaking"),
					role("stopSpeaking", "Stop Speaking"),
				]),
			],
		},
		{
			title: "View",
			items: [
				...item("ToggleSidebar"),
				...item("ResetSidebarWidth"),
				...item("SwitchAddressBar"),
				separator,
				...item("EditTheme"),
				...item("ImportArcThemes"),
				separator,
				...item("ShowDownloads"),
				separator,
				...item("Reload"),
				...item("ReloadWithoutCache"),
				...item("ClearCacheAndReload"),
				...item("ClearCache"),
				...item("GoBack"),
				...item("GoForward"),
				separator,
				...item("ActualSize"),
				...item("ZoomIn"),
				...item("ZoomOut"),
				separator,
				...item("ViewSource"),
				...item("OpenDevTools"),
				...item("OpenUiDevTools"),
				...item("ToggleAgentControl"),
				...item("InstallCommandLineTool"),
				separator,
				...item("PictureInPicture"),
				...item("ToggleFullScreen"),
			],
		},
		// Arc's order: its spaces, which are Bark's profiles, then its tabs, its Archive and extensions.
		{
			title: "Profiles",
			items: [
				...item("NextProfile"),
				...item("PreviousProfile"),
				...submenu("Go to Profile", profiles),
				separator,
				...item("NewProfile"),
				...item("NewPrivateProfile"),
				...item("ClosePrivateProfile"),
			],
		},
		{
			title: "Tabs",
			items: [
				...item("NextTab"),
				...item("PreviousTab"),
				...submenu("Go to Tab", tabs),
				separator,
				...item("TogglePin"),
				...item("ToggleFavorite"),
				separator,
				...item("NewFolder"),
				...item("SplitView"),
				...item("SeparateSplit"),
				separator,
				...item("NewPullRequestsFolder"),
			],
		},
		{
			title: "Archive",
			items: [
				...item("ShowHistory"),
				...item("ShowArchive", "Show Archive"),
				separator,
				...item("ClearToday"),
			],
		},
		{ title: "Extensions", items: [...item("AddExtension"), ...item("ManageExtensions")] },
		{
			title: "Window",
			special: "window",
			items: [
				role("minimize", "Minimize", "⌘M"),
				role("zoom", "Zoom"),
				separator,
				role("front", "Bring All to Front"),
			],
		},
		{
			title: "Help",
			special: "help",
			items: [
				...item("ShowShortcuts"),
				...item("SendFeedback"),
				separator,
				...item("ShowOnboarding"),
				...item("PlayIntro"),
			],
		},
	]
	return menus.flatMap((menu) => {
		const items = tidy(menu.items)
		return items.length === 0 ? [] : [{ ...menu, items }]
	})
}

/**
 * Keeps the menu bar as the browser is: `write` sends the native process a line. It is sent once now, and
 * again only when what it shows changed.
 */
export const installAppMenu = (
	browser: { state: () => BrowserState; onChange: (listener: () => void) => () => void },
	write: (line: string) => void,
) =>
	Effect.gen(function* () {
		let shown = ""
		const send = () => {
			const menus = JSON.stringify(appMenuOf(browser.state()))
			if (menus === shown) return
			shown = menus
			write(`{"op":"appMenu","id":0,"menus":${menus}}`)
		}
		send()
		const stop = browser.onChange(send)
		yield* Effect.addFinalizer(() => Effect.sync(stop))
	})
